// Evaluated only in the trusted outer shell of an isolated preview. No app
// handler is installed in the sandbox and the child cannot select a store.
pub fn exchange(packet: &str) -> Result<String, ()> {
    if packet.len() > 100_000 {
        return Err(());
    }
    let data = serde_json::to_string(packet).map_err(|_| ())?;
    Ok(format!(
        r#"(()=>{{
      const child=document.querySelector('iframe')?.contentWindow;
      if(!child)return '';
      if(!window.receiveArtifact){{
        window.receiveArtifact=true;
        addEventListener('message',e=>{{
          const value=e.data?.packet;
          if(e.source===child && e.origin==='null' && typeof value==='string' && value.length<=65536)
           window.pendingArtifact=value;
        }});
      }}
      const result=window.pendingArtifact||'';
      window.pendingArtifact='';
      child.postMessage({{artifact:JSON.parse({data})}},'*');
      return result;
    }})()"#
    ))
}
