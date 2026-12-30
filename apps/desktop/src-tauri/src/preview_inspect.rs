//! One capture in a disposable process. Never initialize Tauri or its IPC bridge.
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    path::PathBuf,
    time::{Duration, Instant},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub url: String,
    allowed_ports: Vec<u16>,
    pub width: i32,
    pub height: i32,
    pub color_scheme: String,
    pub full_page: bool,
    wait_ms: u64,
    overlap: usize,
    actions: Vec<Value>,
    output: PathBuf,
}
pub fn run() -> Option<()> {
    let input: Request = serde_json::from_reader(std::io::stdin().take(65537)).ok()?;
    let origin = crate::app_preview::origin(&input.url)?;
    let port = tauri::Url::parse(&origin).ok()?.port()?;
    if input.allowed_ports != [port]
        || !(320..=1920).contains(&input.width)
        || !(320..=1600).contains(&input.height)
        || input.actions.len() > 5
        || input.overlap > 65536
        || input.wait_ms > 5000
        || !matches!(input.color_scheme.as_str(), "dark" | "light")
        || input.output.file_name()? != "capture.png"
        || !input
            .output
            .parent()?
            .file_name()?
            .to_str()?
            .starts_with("uuli-inspect-")
    {
        return None;
    }
    let (report, png) = crate::artifact::inspect(&input)?;
    let bytes = serde_json::to_vec(&report).ok()?;
    if bytes.len() > 65536 || png.len() > 8 * 1024 * 1024 {
        return None;
    }
    std::fs::File::create_new(input.output)
        .ok()?
        .write_all(&png)
        .ok()?;
    std::io::stdout().write_all(&bytes).ok()
}

impl Request {
    pub fn report(
        &self,
        eval: impl Fn(&str) -> Option<String>,
        pump: impl Fn() -> Option<()>,
    ) -> Option<Value> {
        let pause = |ms| {
            let until = Instant::now() + Duration::from_millis(ms);
            while Instant::now() < until {
                pump()?;
            }
            Some(())
        };
        let mut waited = self.wait_ms;
        pause(waited)?;
        let mut actions = Vec::new();
        for action in &self.actions {
            let kind = action.get("type")?.as_str()?;
            let ok = if kind == "wait" {
                let ms = action.get("ms")?.as_u64()?;
                if ms > 5000 || waited + ms > 8000 {
                    return None;
                }
                waited += ms;
                pause(ms)?;
                true
            } else {
                // Only a serialized argument crosses into the page.
                let result = eval(&format!("({ACTION})({action})"))?;
                pause(100)?;
                result == "true"
            };
            actions.push(json!({"type":kind,"ok":ok}));
            if !ok {
                break;
            }
        }
        if self.full_page {
            eval("scrollTo(0,0);true")?;
            pause(80)?;
        }
        let raw = eval(&format!("({REPORT})({})", self.overlap))?;
        let mut report: Value = serde_json::from_str(&raw).ok()?;
        report
            .as_object_mut()?
            .insert("actions".into(), actions.into());
        Some(report)
    }
    pub fn size(&self, report: &Value) -> (i32, f64) {
        let height = if self.full_page {
            report["scrollHeight"]
                .as_i64()
                .unwrap_or_default()
                .clamp(self.height as i64, 3200) as i32
        } else {
            self.height
        };
        let limit = if self.full_page { 2048.0 } else { 1568.0 };
        (height, (limit / self.width.max(height) as f64).min(1.0))
    }
}
const ACTION: &str = r#"a=>{
 try{
    if(a.type==='scroll'){scrollBy({left:a.x||0,top:a.y,behavior:'instant'});return true}
    const n=a.selector?document.querySelector(a.selector):[...document.querySelectorAll('button,a,input,[role=button],label,summary,span,div')].reverse().find(n=>n.innerText?.trim()===a.text&&n.getClientRects().length&&getComputedStyle(n).visibility==='visible');
    if(!n||n.disabled||n.matches('input[type=file],input[type=password]'))return false;
    if(a.type==='click')n.click();
    else if(a.type==='fill'&&n.matches('textarea,input')){
        const proto=n instanceof HTMLInputElement?HTMLInputElement.prototype:HTMLTextAreaElement.prototype;
        Object.getOwnPropertyDescriptor(proto,'value').set.call(n,a.value);
        for(const type of ['input','change'])n.dispatchEvent(new Event(type,{bubbles:true}));
    }else return false;
    return true
 }catch{return false}
}"#;
const REPORT: &str = r#"extra=>{
 const root=document.documentElement;
 return JSON.stringify({title:document.title.slice(0,256+extra),path:location.pathname.slice(0,512+extra),
 scrollX,scrollY,scrollWidth:root.scrollWidth,scrollHeight:root.scrollHeight,
 overflow:root.scrollWidth>innerWidth,width:innerWidth,height:innerHeight})
}"#;
