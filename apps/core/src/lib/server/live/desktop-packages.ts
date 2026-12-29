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
async function main(){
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
sys.exit(main())
`;
