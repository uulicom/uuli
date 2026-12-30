// Written to the private tools directory and executed only by the guest shell
// inside AppContainer/Landlock. The host validates registry destinations
// independently, even if a package rewrites these files. No project command,
// manifest, compiler or package code runs on the host.
export const packageSource = String.raw`
const fs=require('node:fs'),path=require('node:path'),https=require('node:https');
const {spawnSync,spawn}=require('node:child_process');
const {createHash}=require('node:crypto');
const [tool,...args]=process.argv.slice(2);
const env=process.env;
const scratch=env.HOME;
const win=process.platform==='win32';
// JS realpath walks the drive root, which is outside the AppContainer.
// The native variant resolves the actual handle within the granted tree.
if(win){
 fs.realpathSync=Object.assign(fs.realpathSync.native,{native:fs.realpathSync.native});
 fs.realpath=Object.assign(fs.realpath.native,{native:fs.realpath.native});
}
async function get(url,headers={}){
 const target=new URL(url);
 if(target.protocol!=='https:'||target.username||target.password)throw Error('Expected HTTPS');
 return new Promise((resolve,reject)=>{
  https.get(target,{agent:false,headers},response=>{
   const chunks=[];
   let total=0;
   response.on('error',reject);
   response.on('data',chunk=>{
    total+=chunk.length;
    if(total>256*1024*1024)response.destroy(Error('Package too large'));
    else chunks.push(chunk);
   });
   response.on('end',()=>resolve({status:response.statusCode,headers:response.headers,body:Buffer.concat(chunks)}));
  }).on('error',reject);
 });
}
async function download(url,file,checksum){
 const {status,body}=await get(url);
 if(status!==200)throw Error('Registry returned '+status+' for '+url);
 if(checksum && createHash('sha256').update(body).digest('hex')!==checksum)throw Error('Package checksum mismatch');
 fs.mkdirSync(path.dirname(file),{recursive:true});
 fs.writeFileSync(file,body);
}
const run=(exe,argv)=> {
 const result=spawnSync(exe,argv,{stdio:['ignore','inherit','inherit'],env});
 if(result.error)throw result.error;
 process.exitCode=result.status??1;
};
async function cargo(){
 // Cargo chooses versions and verifies the archives itself. Probe fetch
 // only, never replay build scripts or a user command to resolve packages.
 const exe=env.UULI_CARGO;
 const root=path.join(env.CARGO_HOME,'mirror');
 fs.mkdirSync(path.join(root,'index'),{recursive:true});
 fs.writeFileSync(path.join(env.CARGO_HOME,'config.toml'),
  '[source.crates-io]\nreplace-with="uuli"\n[source.uuli]\nlocal-registry='+JSON.stringify(root)+'\n');
 const probe=['fetch','--offline'];
 for(const [i,arg] of args.entries()){
  if(arg==='--')break;
  if(arg==='--manifest-path'||arg==='--target')probe.push(arg,args[i+1]);
  if(/^(--manifest-path=|--target=|--locked$)/.test(arg))probe.push(arg);
 }
 const seen=new Set();
 async function index(name){
  name=name.toLowerCase();
  if(!/^[a-z0-9_-]+$/.test(name))throw Error('Invalid crate name');
  const key=(name.length<3?name.length:name.length===3?'3/'+name[0]:name.slice(0,2)+'/'+name.slice(2,4))+'/'+name;
  await download('https://index.crates.io/'+key,path.join(root,'index',key));
 }
 if(args[0]==='add' && args[1])await index(args[1].split('@')[0]);
 for(let attempt=0;attempt<4096;attempt++){
  const log=path.join(scratch,'cargo-log');
  const fd=fs.openSync(log,'w');
  const r=spawnSync(exe,probe,{env,stdio:['ignore',fd,fd]});
  fs.closeSync(fd);
  const diagnostic=fs.readFileSync(log,'utf8');
  if(r.error)throw r.error;
  if(!r.status)break;
  const missing=/no matching package named .([a-zA-Z0-9_-]+). found/.exec(diagnostic);
  const archive=/failed to download .([a-zA-Z0-9_-]+) v([0-9][0-9a-zA-Z.+-]*)/.exec(diagnostic);
  const key=missing?.[1]||archive?.[0];
  if(!key||seen.has(key))break;
  seen.add(key);
  if(missing)await index(missing[1]);
  else {
   const file=archive[1]+'-'+archive[2]+'.crate';
   await download('https://static.crates.io/crates/'+archive[1]+'/'+file,path.join(root,file));
  }
 }
 run(exe,args);
}
async function pip(){
 // A pinned pure-Python wheel also works with distributions which ship
 // python3 without ensurepip. pip handles resolution, hashes and extraction.
 const wheel=path.join(scratch,'pip.whl');
 await download('https://files.pythonhosted.org/packages/81/58/267b69da183283de67d6f1567dca30b7725f556a5a96451a096e426097e4/pip-26.3.1-py3-none-any.whl',wheel,'5a08f47025d7d2502ca1434017098ba9ad26ab253cbfde8065aa4accc0d22afb');
 // Windows AppContainers cannot create arbitrary named pipes. Use two
 // atomic files inside private scratch for the installer's serial GETs.
 if(tool==='uv'){
  const {body}=await get('https://pypi.org/pypi/uv/0.14.0/json');
  const expected=win?(process.arch==='arm64'?'f16a8c333b11056609b5827f2ea7fe863fd73b6110cc8626bcb4ff1e848f34c5':'bf2aa77b0798ddc74520593c4a89f37deca603761eec08a792587a934f42ecb3'):
    (process.arch==='arm64'?'8e0f49f43a6b8dffa1101e53543e751f8ef2b89e2554b820dfd556bc4a4ae3c3':'db600d1278ae358b79cad74f956e1e147a9d234303dbf67c2749bb9f0446bb66');
  const selected=JSON.parse(body).urls.find(f=>f.digests.sha256===expected);
  await download(selected.url,path.join(scratch,'uv.whl'),expected);
 }
 const request=path.join(scratch,'request');
 const response=path.join(scratch,'response');
 const child=spawn(env.UULI_PYTHON,[path.join(__dirname,'pip-run.py'),wheel,...args],{env,stdio:['ignore','inherit','inherit']});
 let done=false;
 child.on('error',err=>{console.error(err.message);process.exitCode=1;done=true});
 child.on('exit',code=>{process.exitCode=code??1;done=true});
 let n=0;
 while(!done){
  if(!fs.existsSync(request)){await new Promise(resolve=>setTimeout(resolve,20));continue}
  let result=null;
  try{
   const {url,accept}=JSON.parse(fs.readFileSync(request,'utf8'));
   const {status,headers,body}=await get(url,{Accept:accept,'Accept-Encoding':'identity'});
   const file=path.join(scratch,'response-'+n++);
   fs.writeFileSync(file,body,{flag:'wx'});
   result={status,headers,file};
  }catch{}
  fs.unlinkSync(request);
  fs.writeFileSync(response+'.tmp',JSON.stringify(result));
  fs.renameSync(response+'.tmp',response);
 }
}
// Package managers run under the same policy as package scripts. Pinned
// fallback clients live only in job scratch, never in the user's PATH.
const binaries={
 pnpm:['10.34.10','0/VP2B0ZRYbSINWus5ieYnqjzQrYomFiuuKkpuCkF41emQVtjTP2MDSwYz2pQsf1n4Q7q6Nxapg3qCbJqqAeSg=='],
 yarn:['1.22.22','prL3kGtyG7o9Z9Sv8IPfBNrWTDmXB4Qbes8A9rEzt6wkJV8mUvoirjU0Mp3GGAU06Y0XQyA3/2/RQFVuK7MTfg=='],
 'bun-linux-x64':['1.5.0','D42dKQKqEJGGJ7ECSHkF8BV2M/nTP6ZJPr1p1ph3LHo79R4WPicLRDewd9O7yLRnExExNmr033YebWE8INHAPg=='],
 'bun-linux-aarch64':['1.5.0','2wuCl4uzDRyEcce91YcO/znzgCJPHNQ4tWp8tA24hreFW0jVlOwochNZ4ikPQ7rLFuh13ZpnWj766m3JcrVYhQ=='],
 'bun-windows-x64':['1.5.0','9iCXtcNoh0fpbjttB6ee1m2nAJ2RNQSWbL4gW9DYW5NQfn61Twx/y3E3Ht5vlyD5eN3DKd5DaNJjkhy/IZ3+Fg=='],
 'bun-windows-aarch64':['1.5.0','ggpDqzEelHMQ3oEQXE+oRcOozstKZdDe9UJVZMsvCzZSIVQXSHAfv36xOZfIk9tj2y2nm0wBaiJfCQxgInEQeg==']
};
const npmModule=name=>require(path.join(__dirname,'npm-lib','node_modules',name));
async function jsManager(){
 const bun=tool==='bun';
 const name=bun?'bun-'+(win?'windows':'linux')+'-'+(process.arch==='arm64'?'aarch64':'x64'):tool;
 const [version,digest]=binaries[name];
 const dest=path.join(scratch,name);
 const tar=path.join(scratch,name+'.tgz');
 if(!fs.existsSync(dest)){
  const {body}=await get('https://registry.npmjs.org/'+(bun?'@oven/':'')+name+'/-/'+name+'-'+version+'.tgz');
  if(createHash('sha512').update(body).digest('base64')!==digest)throw Error('Unexpected manager digest');
  fs.writeFileSync(tar,body);
  fs.mkdirSync(dest);
  await npmModule('tar').x({file:tar,cwd:dest,strip:1});
 }
 if(!bun){
  if(win && tool==='pnpm'){
   env.npm_config_node_linker='hoisted';
   env.npm_config_package_import_method='copy';
  }
  const entry=path.join(dest,'bin',tool+(tool==='pnpm'?'.cjs':'.js'));
  // Yarn Classic polls process.memoryUsage for its optional peak
  // memory counter. Landlock blocks /proc, so omit that measurement.
  if(tool==='yarn'&&!win){
   const memory=process.memoryUsage;
   process.memoryUsage=Object.assign(()=>{
    try{return memory()}catch(e){if(e.code!=='EACCES')throw e;return {rss:0,heapUsed:require('node:v8').getHeapStatistics().used_heap_size}}
   },memory);
  }
  process.argv=[process.execPath,entry,...args];
  require(entry);
  return;
 }
 // Bun can install offline from a migrated lock and a populated package
 // cache. Resolve in a disposable directory, never replace an npm lock.
 const cache=path.join(scratch,'bun-cache');
 const staging=fs.mkdtempSync(path.join(scratch,'resolve-'));
 const options={path:staging,packageLockOnly:true,ignoreScripts:true,audit:false,fund:false,cache:env.npm_config_cache};
 const manifest='package.json';
 fs.copyFileSync(manifest,path.join(staging,manifest));
 const adding=args.slice(1).filter(a=>!a.startsWith('-'));
 const cwd=process.cwd();
 try{
  process.chdir(staging);
  const arb=new (npmModule('@npmcli/arborist'))(options);
  await arb.reify({...options,add:adding,saveType:args.includes('-d')||args.includes('--dev')?'dev':undefined});
 }finally{process.chdir(cwd)}
 const lock=JSON.parse(fs.readFileSync(path.join(staging,'package-lock.json'),'utf8'));
 const pacote=npmModule('pacote');
 for(const [location,pkg] of Object.entries(lock.packages)){
  if(!location || !pkg.resolved || !pkg.integrity)continue;
  const id=pkg.name||location.split('node_modules/').pop();
  if(!/^(?:@[\w.-]+\/)?[\w.-]+$/.test(id))throw Error('Invalid package name');
  const target=path.join(cache,id+'@'+pkg.version+'@@@1');
  if(!fs.existsSync(target))await pacote.extract(pkg.resolved,target,{integrity:pkg.integrity,cache:env.npm_config_cache});
 }
 const binary=path.join(dest,'bin',win?'bun.exe':'bun');
 const temporary=!fs.existsSync('package-lock.json')&&!fs.existsSync('bun.lock')&&!fs.existsSync('bun.lockb');
 if(temporary)fs.copyFileSync(path.join(staging,'package-lock.json'),'package-lock.json',fs.constants.COPYFILE_EXCL);
 try{
  if(adding.length)fs.copyFileSync(path.join(staging,manifest),manifest);
  run(binary,['install','--offline','--cache-dir',cache,...args.slice(1).filter(a=>a.startsWith('-'))]);
 }finally{if(temporary)fs.unlinkSync('package-lock.json')}
 process.stdin.unref?.();
}
async function main(){
 if(['bun','pnpm','yarn'].includes(tool))return jsManager();
 if(tool==='cargo')return cargo();
 if(tool.startsWith('python')){
  if(args[0]!=='-m'||args[1]!=='pip')return run(env.UULI_PYTHON,args);
  args.splice(0,2);
 }
 return pip();
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
`;

export const pipSource = String.raw`
import sys, json, os, time, pathlib
if sys.platform=='linux':
    sys.path[:]=[p for p in sys.path if not p.startswith('/usr/local/')]
sys.path.insert(0,sys.argv.pop(1))
from pip._internal.cli.main import main
import pip._internal.network.session as session
session.user_agent=lambda: 'pip'
if sys.platform=='linux':
    # Named chmod is outside Landlock coverage. Use a checked file handle.
    original=os.chmod
    def chmod(path,mode,*,dir_fd=None,follow_symlinks=True):
        if isinstance(path,int):
            return original(path,mode)
        fd=os.open(path,os.O_RDONLY|os.O_NONBLOCK|(0 if follow_symlinks else os.O_NOFOLLOW),dir_fd=dir_fd)
        try:
            os.fchmod(fd,mode)
        finally:
            os.close(fd)
    os.chmod=chmod
elif sys.platform=='win32':
    # Python 3.13 mode 0700 installs an ACL excluding this AppContainer
    # itself. Inherit the private job directory's SID on temporary folders.
    mkdir=os.mkdir
    def inherited(path,mode=0o777,*,dir_fd=None):
        return mkdir(path,0o777 if mode==0o700 else mode,dir_fd=dir_fd)
    os.mkdir=inherited
from pip._vendor.requests.adapters import HTTPAdapter
from pip._vendor.requests.exceptions import ConnectionError
from pip._vendor.urllib3.response import HTTPResponse

def send(self, request, **kwargs):
    if request.method != 'GET':
        raise ConnectionError('Only package downloads are available')
    scratch=pathlib.Path(os.environ['HOME'])
    tmp=scratch/'request.tmp'
    tmp.write_text(json.dumps(dict(url=request.url,accept=request.headers.get('Accept','*/*'))),encoding='utf8')
    tmp.replace(scratch/'request')
    response=scratch/'response'
    while not response.exists():
        time.sleep(0.02)
    result=json.loads(response.read_text(encoding='utf8'))
    response.unlink()
    if not result:
        raise ConnectionError('Package registry unavailable')
    raw=HTTPResponse(body=open(result['file'],'rb'),status=result['status'],headers=result['headers'],preload_content=False)
    return self.build_response(request,raw)
HTTPAdapter.send=send
scratch=pathlib.Path(os.environ['HOME'])
if not (scratch/'uv.whl').exists():
    sys.exit(main())
# Resolve registry wheels through the same transport. uv itself owns
# environment creation, dependency checking, the lock and installation.
import zipfile,subprocess,tomllib
binary='uv.exe' if os.name=='nt' else 'uv'
exe=scratch/binary
with zipfile.ZipFile(scratch/'uv.whl') as archive:
    exe.write_bytes(archive.read(next(n for n in archive.namelist() if n.endswith('/'+binary))))
os.chmod(exe,0o700)
target=os.environ.pop('PIP_TARGET',None)
args=sys.argv[1:]
requirements=[]
if args[0]=='pip' and args[1] in ('install','sync'):
    requirements=args[2:]
    if args[1]=='sync': requirements=['-r',*requirements]
    if target: args.extend(['--target',target])
else:
    project=pathlib.Path('pyproject.toml')
    if project.exists():
        spec=tomllib.loads(project.read_text(encoding='utf8'))
        requirements.extend(spec.get('project',{}).get('dependencies',[]))
        requirements.extend(dep for dep in spec.get('dependency-groups',{}).get('dev',[]) if isinstance(dep,str))
        requirements.extend(spec.get('build-system',{}).get('requires',[]))
    if args[0]=='add': requirements.extend(a for a in args[1:] if not a.startswith('-'))
mirror=pathlib.Path('.venv')/'uuli-wheels' if args[0]=='pip' else pathlib.Path('.uuli-wheels')
mirror.mkdir(parents=True,exist_ok=True)
if requirements:
    code=main(['download','--dest',str(mirror),*requirements])
    if code: sys.exit(code)
os.environ.update(UV_OFFLINE='1',UV_FIND_LINKS=str(mirror.resolve()),UV_PYTHON=sys.executable,UV_PYTHON_DOWNLOADS='never',UV_LINK_MODE='copy')
sys.exit(subprocess.run([str(exe),*args]).returncode)
`;
