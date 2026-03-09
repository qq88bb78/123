import { useState, useEffect, useRef } from "react";

// ─── Constants ────────────────────────────────────────────────────────────────
const REVIEW_INTERVALS = [1, 2, 4, 7, 15, 30, 60];
const LEVEL_COLORS = {
  N5:{bg:"#dcfce7",text:"#166534",border:"#86efac"},
  N4:{bg:"#dbeafe",text:"#1e40af",border:"#93c5fd"},
  N3:{bg:"#fef9c3",text:"#854d0e",border:"#fde047"},
  N2:{bg:"#fed7aa",text:"#9a3412",border:"#fb923c"},
  N1:{bg:"#fce7f3",text:"#9d174d",border:"#f9a8d4"},
};
const PROXY = "https://api.allorigins.win/get?url=";

function getNextReview(count) {
  const days = REVIEW_INTERVALS[Math.min(count, REVIEW_INTERVALS.length-1)];
  const d = new Date(); d.setDate(d.getDate()+days); return d.toISOString();
}
function parseDuration(iso) {
  const m = iso?.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return "0:00";
  const h=+(m[1]||0),min=+(m[2]||0),s=+(m[3]||0);
  return h?`${h}:${String(min).padStart(2,"0")}:${String(s).padStart(2,"0")}`:`${min}:${String(s).padStart(2,"0")}`;
}
function secToTime(s) {
  s=Math.floor(s); const m=Math.floor(s/60); return `${m}:${String(s%60).padStart(2,"0")}`;
}
function fmtCount(n) {
  if (!n) return ""; n=parseInt(n);
  if (n>=1e8) return (n/1e8).toFixed(1)+"亿";
  if (n>=1e4) return Math.round(n/1e4)+"万";
  return n.toLocaleString();
}
function extractYtId(input) {
  const ps=[/youtu\.be\/([^?&#/]+)/,/[?&]v=([^&#]+)/,/embed\/([^?/]+)/,/^([a-zA-Z0-9_-]{11})$/];
  for (const p of ps){const m=input.match(p);if(m)return m[1];} return null;
}

// ─── YouTube API ──────────────────────────────────────────────────────────────
async function ytSearch(query, apiKey, pageToken="") {
  const p=new URLSearchParams({part:"snippet",type:"video",maxResults:12,relevanceLanguage:"ja",q:query,key:apiKey,...(pageToken?{pageToken}:{})});
  const res=await fetch(`https://www.googleapis.com/youtube/v3/search?${p}`);
  if(!res.ok){const e=await res.json().catch(()=>({}));throw new Error(e?.error?.message||`YouTube搜索失败(${res.status})`);}
  return res.json();
}
async function ytDetails(ids, apiKey) {
  const res=await fetch(`https://www.googleapis.com/youtube/v3/videos?id=${ids.join(",")}&key=${apiKey}&part=snippet,contentDetails,statistics`);
  return (await res.json()).items||[];
}
async function fetchYtCaptions(videoId) {
  for (const lang of ["ja","ja-JP"]) {
    try {
      const url=`https://www.youtube.com/api/timedtext?v=${videoId}&lang=${lang}&fmt=json3`;
      const res=await fetch(`${PROXY}${encodeURIComponent(url)}`);
      if(!res.ok) continue;
      const wrapper=await res.json(); if(!wrapper.contents) continue;
      const raw=JSON.parse(wrapper.contents); if(!raw.events?.length) continue;
      const lines=[]; let buf=[],bufStart=0,bufEnd=0;
      for(const ev of raw.events){
        if(!ev.segs) continue;
        const text=ev.segs.map(s=>s.utf8||"").join("").replace(/\n/g," ").trim();
        if(!text) continue;
        const s0=Math.floor(ev.tStartMs/1000),s1=Math.floor((ev.tStartMs+(ev.dDurationMs||3000))/1000);
        if(!buf.length) bufStart=s0;
        buf.push(text); bufEnd=s1;
        const c=buf.join("");
        if(c.length>=20||/[。！？]/.test(c)){lines.push({start:bufStart,end:bufEnd,ja:c});buf=[];}
      }
      if(buf.length) lines.push({start:bufStart,end:bufEnd,ja:buf.join("")});
      if(lines.length>2) return lines;
    } catch(_){ continue; }
  }
  return [];
}

// ─── Bilibili helpers (no API calls needed) ──────────────────────────────────
function extractBvid(input) {
  const patterns = [
    /bilibili\.com\/video\/(BV[a-zA-Z0-9]+)/,
    /^(BV[a-zA-Z0-9]+)$/i,
    /(BV[a-zA-Z0-9]{10})/,
  ];
  for (const p of patterns) { const m = input.match(p); if (m) return m[1]; }
  return null;
}

// ─── Claude AI ────────────────────────────────────────────────────────────────
async function analyzeWithClaude(meta, rawSubs) {
  const hasRaw=rawSubs.length>0;
  const sample=rawSubs.slice(0,15).map((s,i)=>`${i+1}. ${s.ja}`).join("\n");
  const prompt=`你是日语教学内容分析师。分析以下视频并返回JSON（只返回JSON）。\n\n视频标题: ${meta.title}\n描述: ${(meta.description||"").slice(0,200)}\n${hasRaw?`\n日语字幕样本:\n${sample}`:"（无字幕）"}\n\n返回格式:\n{\n  "titleZh":"中文标题",\n  "level":"N5/N4/N3/N2/N1",\n  "tags":["标签1","标签2","标签3"],\n  "description":"一句话简介（30字内）",\n  "subtitles":[${hasRaw?`前${Math.min(20,rawSubs.length)}条，每条:{"ja":"原文","zh":"译文","words":["词1","词2","词3"]}`:`8条示例:{"ja":"日文句","zh":"中文","words":["词1","词2","词3"]}`}]\n}`;
  const res=await fetch("https://api.anthropic.com/v1/messages",{
    method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({model:"claude-sonnet-4-20250514",max_tokens:3500,messages:[{role:"user",content:prompt}]}),
  });
  const data=await res.json();
  const text=data.content?.map(c=>c.text||"").join("").replace(/```json|```/gi,"").trim();
  try{return JSON.parse(text);}catch{throw new Error("AI分析失败，请重试");}
}

// ─── Shared UI ────────────────────────────────────────────────────────────────
function Spinner(){return <div style={{width:15,height:15,border:"2px solid rgba(255,255,255,0.15)",borderTop:"2px solid #f5c842",borderRadius:"50%",animation:"spin 0.7s linear infinite",flexShrink:0}}/>;}
function LevelBadge({level,size="sm"}){
  const c=LEVEL_COLORS[level]||LEVEL_COLORS.N3;
  return <span style={{background:c.bg,color:c.text,border:`1px solid ${c.border}`,borderRadius:6,padding:size==="sm"?"2px 8px":"4px 14px",fontSize:size==="sm"?11:13,fontWeight:700,letterSpacing:1,whiteSpace:"nowrap"}}>{level}</span>;
}
function TagPill({tag}){return <span style={{background:"rgba(255,255,255,0.06)",color:"#9ca3af",border:"1px solid rgba(255,255,255,0.08)",borderRadius:20,padding:"2px 9px",fontSize:11,whiteSpace:"nowrap"}}>{tag}</span>;}
function PlatformBadge({platform}){
  const isYt=platform==="youtube";
  return <span style={{background:isYt?"rgba(255,0,0,0.15)":"rgba(0,161,214,0.15)",color:isYt?"#ff6b6b":"#00a1d6",border:`1px solid ${isYt?"rgba(255,0,0,0.25)":"rgba(0,161,214,0.25)"}`,borderRadius:5,padding:"1px 7px",fontSize:10,fontWeight:700,whiteSpace:"nowrap"}}>{isYt?"YouTube":"B站"}</span>;
}

// ─── Settings Modal ───────────────────────────────────────────────────────────
function SettingsModal({apiKey,onSave,onClose}){
  const [key,setKey]=useState(apiKey);
  return(
    <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.88)",zIndex:400,display:"flex",alignItems:"center",justifyContent:"center",padding:20}}>
      <div style={{background:"#0d1117",border:"1px solid rgba(255,255,255,0.1)",borderRadius:20,width:500,padding:32}}>
        <div style={{color:"#f5c842",fontSize:10,letterSpacing:3,textTransform:"uppercase",marginBottom:4}}>Settings</div>
        <div style={{color:"#fff",fontSize:18,fontWeight:800,marginBottom:6}}>API 密钥设置</div>
        <div style={{color:"#6b7280",fontSize:13,marginBottom:24}}>B站无需密钥，YouTube 需要以下配置</div>
        <label style={{color:"#9ca3af",fontSize:12,display:"block",marginBottom:8}}>YouTube Data API v3 密钥</label>
        <input value={key} onChange={e=>setKey(e.target.value)} placeholder="AIzaSy..."
          style={{width:"100%",background:"rgba(255,255,255,0.05)",border:"1px solid rgba(255,255,255,0.12)",borderRadius:10,padding:"11px 16px",color:"#fff",fontSize:13,outline:"none",fontFamily:"monospace",boxSizing:"border-box",marginBottom:8}}/>
        <div style={{color:"#6b7280",fontSize:12,lineHeight:1.8,marginBottom:24}}>
          获取：<span style={{color:"#f5c842"}}>console.cloud.google.com</span> → 启用 YouTube Data API v3 → 创建 API 密钥
        </div>
        <div style={{background:"rgba(0,161,214,0.06)",border:"1px solid rgba(0,161,214,0.2)",borderRadius:10,padding:"11px 14px",marginBottom:24}}>
          <div style={{color:"#00a1d6",fontSize:12,fontWeight:600,marginBottom:4}}>📺 B站无需配置</div>
          <div style={{color:"#6b7280",fontSize:12}}>B站搜索和字幕均免费调用，无需 API Key，在中国大陆可直接访问</div>
        </div>
        <div style={{display:"flex",gap:10}}>
          <button onClick={onClose} style={{flex:1,background:"rgba(255,255,255,0.06)",border:"1px solid rgba(255,255,255,0.1)",color:"#9ca3af",borderRadius:10,padding:12,cursor:"pointer",fontFamily:"inherit",fontSize:14}}>取消</button>
          <button onClick={()=>{onSave(key.trim());onClose();}} style={{flex:2,background:"#f5c842",color:"#080b12",border:"none",borderRadius:10,padding:12,fontWeight:700,cursor:"pointer",fontFamily:"inherit",fontSize:14}}>保存</button>
        </div>
      </div>
    </div>
  );
}

// ─── Import pipeline (shared logic) ──────────────────────────────────────────
async function runImportPipeline(platform, item, apiKey, addLog) {
  let meta={}, rawSubs=[];

  if (platform==="youtube") {
    const videoId=item.id.videoId;
    const det=item._detail||{};
    meta={title:det.snippet?.title||item.snippet.title,description:det.snippet?.description||"",thumbnail:det.snippet?.thumbnails?.high?.url||item.snippet.thumbnails?.high?.url||"",duration:parseDuration(det.contentDetails?.duration||""),tags:det.snippet?.tags?.slice(0,6)||[]};
    addLog("📝 正在抓取日语字幕...");
    try{rawSubs=await fetchYtCaptions(videoId);addLog(rawSubs.length?`✅ 获取到 ${rawSubs.length} 条字幕`:"⚠️ 无字幕，AI 将生成示例",rawSubs.length?"success":"warn");}
    catch(e){addLog("⚠️ 字幕抓取失败，AI 生成示例","warn");}
  } else {
    // Bilibili - title provided directly by user, no API needed
    meta={title:item.title||"",description:item.description||"",thumbnail:"",duration:"",tags:[]};
    addLog("✅ 已获取视频标题，跳过字幕抓取");
    addLog("⚠️ B站字幕由 AI 根据标题生成","warn");
  }

  addLog("🤖 Claude AI 翻译中...");
  const analysis=await analyzeWithClaude(meta,rawSubs);
  addLog(`✅ 难度：${analysis.level}　标签：${analysis.tags?.join("、")}`,"success");

  const finalSubs=rawSubs.length>0
    ?rawSubs.slice(0,20).map((r,i)=>{const ai=analysis.subtitles?.[i]||{};return{id:`s${i}`,start:r.start,end:r.end,ja:r.ja,zh:ai.zh||"",words:ai.words||[]};})
    :(analysis.subtitles||[]).map((s,i)=>({id:`s${i}`,start:i*6,end:(i+1)*6,ja:s.ja,zh:s.zh,words:s.words||[]}));

  const id=platform==="youtube"?`yt_${item.id.videoId}`:`bili_${item.bvid}`;
  return {id,platform,youtubeId:platform==="youtube"?item.id.videoId:null,bvid:platform==="bilibili"?item.bvid:null,title:meta.title,titleZh:analysis.titleZh||"",level:analysis.level||"N3",tags:analysis.tags||[],duration:meta.duration,thumbnail:meta.thumbnail,description:analysis.description||"",subtitles:finalSubs,importedAt:new Date().toISOString()};
}

// ─── Bilibili Import Modal (no API needed, 100% reliable) ───────────────────
function BiliImportModal({onImported, onClose}){
  const [url,   setUrl]    = useState("");
  const [title, setTitle]  = useState("");
  const [bvid,  setBvid]   = useState(null);
  const [step,  setStep]   = useState("input"); // input | preview | importing | done
  const [importLog, setImportLog] = useState([]);
  const [importErr, setImportErr] = useState("");
  const [preview,   setPreview]   = useState(null);
  const inputRef = useRef();
  useEffect(()=>{ setTimeout(()=>inputRef.current?.focus(), 80); },[]);

  function addLog(msg, type="info"){ setImportLog(l=>[...l,{msg,type,id:Date.now()+Math.random()}]); }

  function handleUrlChange(val){
    setUrl(val);
    const id = extractBvid(val.trim());
    setBvid(id||null);
    if(!id) setTitle("");
  }

  function goToPreview(){
    if(!bvid) return;
    setStep("preview");
  }

  async function handleImport(){
    if(!bvid||!title.trim()) return;
    setStep("importing"); setImportLog([]); setImportErr("");
    try {
      const item = { bvid, title: title.trim(), description: "" };
      const video = await runImportPipeline("bilibili", item, null, addLog);
      setPreview(video);
      setStep("done");
      addLog("🎉 准备就绪！","success");
    } catch(e) {
      setImportErr(e.message||"导入失败");
      setStep("preview");
      addLog(`❌ ${e.message}`,"error");
    }
  }

  const logColors={info:"#9ca3af",success:"#4ade80",warn:"#f5c842",error:"#f87171"};
  const isValidBvid = !!bvid;

  return(
    <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.92)",zIndex:300,display:"flex",alignItems:"center",justifyContent:"center",padding:20}}>
      <div style={{background:"#0d1117",border:"1px solid rgba(0,161,214,0.3)",borderRadius:22,width:"100%",maxWidth:700,maxHeight:"92vh",display:"flex",flexDirection:"column"}}>

        {/* Header */}
        <div style={{padding:"16px 20px",borderBottom:"1px solid rgba(255,255,255,0.06)",display:"flex",gap:10,alignItems:"center",flexShrink:0}}>
          <div style={{background:"rgba(0,161,214,0.12)",border:"1px solid rgba(0,161,214,0.3)",borderRadius:8,padding:"4px 12px",color:"#00a1d6",fontSize:12,fontWeight:700}}>📺 B站导入</div>
          {(step==="preview"||step==="done")&&<button onClick={()=>{setStep("input");setPreview(null);setImportLog([]);setImportErr("");}} style={{background:"rgba(255,255,255,0.07)",border:"none",color:"#9ca3af",borderRadius:8,padding:"6px 12px",cursor:"pointer",fontSize:12,fontFamily:"inherit"}}>← 返回</button>}
          <div style={{flex:1}}/>
          <button onClick={onClose} style={{background:"rgba(255,255,255,0.07)",border:"none",color:"#9ca3af",width:28,height:28,borderRadius:14,cursor:"pointer",fontSize:12}}>✕</button>
        </div>

        <div style={{flex:1,overflowY:"auto",padding:24}}>

          {/* ── Step 1: Input URL ── */}
          {step==="input"&&<>
            {/* How-to guide */}
            <div style={{background:"rgba(0,161,214,0.05)",border:"1px solid rgba(0,161,214,0.18)",borderRadius:14,padding:"18px 20px",marginBottom:24}}>
              <div style={{color:"#00a1d6",fontWeight:700,fontSize:14,marginBottom:14}}>📋 三步导入 B站日语视频</div>
              <div style={{display:"flex",flexDirection:"column",gap:12}}>
                {[
                  {n:"1",text:"打开 bilibili.com，搜索想学的日语视频"},
                  {n:"2",text:"进入视频页面，复制浏览器地址栏的链接"},
                  {n:"3",text:"粘贴到下方，填写视频标题，点击导入"},
                ].map(s=>(
                  <div key={s.n} style={{display:"flex",gap:12,alignItems:"flex-start"}}>
                    <div style={{background:"rgba(0,161,214,0.2)",color:"#00a1d6",width:22,height:22,borderRadius:"50%",display:"flex",alignItems:"center",justifyContent:"center",fontSize:12,fontWeight:700,flexShrink:0,marginTop:1}}>{s.n}</div>
                    <div style={{color:"#c9d1d9",fontSize:13,lineHeight:1.6}}>{s.text}</div>
                  </div>
                ))}
              </div>
            </div>

            {/* URL Input */}
            <div style={{marginBottom:16}}>
              <label style={{color:"#9ca3af",fontSize:12,display:"block",marginBottom:8}}>B站视频链接或 BV 号</label>
              <div style={{position:"relative",display:"flex",alignItems:"center"}}>
                <input ref={inputRef} value={url} onChange={e=>handleUrlChange(e.target.value)}
                  placeholder="https://www.bilibili.com/video/BV1xx411c7mD  或直接填 BV1xx411c7mD"
                  style={{width:"100%",background:"rgba(255,255,255,0.05)",border:`1px solid ${isValidBvid?"rgba(0,161,214,0.5)":"rgba(255,255,255,0.12)"}`,borderRadius:10,padding:"12px 16px",color:"#fff",fontSize:13,outline:"none",fontFamily:"monospace",boxSizing:"border-box",transition:"border 0.2s"}}/>
                {isValidBvid&&<div style={{position:"absolute",right:12,color:"#00a1d6",fontSize:12,fontWeight:700,pointerEvents:"none"}}>✓ {bvid}</div>}
              </div>
              {url&&!isValidBvid&&<div style={{color:"#f87171",fontSize:11,marginTop:6}}>⚠️ 未识别到 BV 号，请检查链接格式</div>}
            </div>

            {/* Title Input */}
            <div style={{marginBottom:24}}>
              <label style={{color:"#9ca3af",fontSize:12,display:"block",marginBottom:8}}>
                视频标题 <span style={{color:"#6b7280"}}>(用于 AI 分析难度和生成字幕)</span>
              </label>
              <input value={title} onChange={e=>setTitle(e.target.value)}
                placeholder="例如：日本語日常会話 初心者向け、JLPT N4 文法解説..."
                style={{width:"100%",background:"rgba(255,255,255,0.05)",border:"1px solid rgba(255,255,255,0.12)",borderRadius:10,padding:"12px 16px",color:"#fff",fontSize:13,outline:"none",fontFamily:"inherit",boxSizing:"border-box"}}/>
              <div style={{color:"#6b7280",fontSize:11,marginTop:6}}>标题可以从 B站视频页面复制，越准确 AI 生成的字幕质量越好</div>
            </div>

            <button onClick={goToPreview} disabled={!isValidBvid||!title.trim()}
              style={{width:"100%",background:isValidBvid&&title.trim()?"#00a1d6":"rgba(255,255,255,0.05)",color:isValidBvid&&title.trim()?"#fff":"#4b5563",border:"none",borderRadius:12,padding:"14px 0",fontSize:15,fontWeight:700,cursor:isValidBvid&&title.trim()?"pointer":"not-allowed",fontFamily:"inherit",transition:"all 0.2s"}}>
              下一步：预览视频 →
            </button>
          </>}

          {/* ── Step 2: Preview ── */}
          {step==="preview"&&<>
            <div style={{color:"#9ca3af",fontSize:12,marginBottom:12}}>确认是这个视频吗？</div>
            <div style={{borderRadius:12,overflow:"hidden",aspectRatio:"16/9",background:"#000",marginBottom:20}}>
              <iframe
                src={`https://player.bilibili.com/player.html?bvid=${bvid}&page=1&high_quality=1&danmaku=0&autoplay=0`}
                style={{width:"100%",height:"100%",border:"none"}} allowFullScreen/>
            </div>
            <div style={{background:"rgba(255,255,255,0.03)",border:"1px solid rgba(255,255,255,0.08)",borderRadius:12,padding:"14px 16px",marginBottom:20}}>
              <div style={{color:"#f0f0f0",fontSize:14,fontWeight:700,marginBottom:4}}>{title}</div>
              <div style={{color:"#6b7280",fontSize:12}}>BV号：{bvid}</div>
            </div>
            {importErr&&<div style={{background:"rgba(239,68,68,0.08)",border:"1px solid rgba(239,68,68,0.2)",borderRadius:9,padding:"10px 13px",color:"#f87171",fontSize:13,marginBottom:16}}>❌ {importErr}</div>}
            <button onClick={handleImport}
              style={{width:"100%",background:"#00a1d6",color:"#fff",border:"none",borderRadius:12,padding:"14px 0",fontSize:15,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>
              🤖 确认，AI 开始分析字幕
            </button>
          </>}

          {/* ── Step 3: Importing ── */}
          {step==="importing"&&<>
            <div style={{background:"rgba(0,0,0,0.5)",borderRadius:12,padding:"16px 18px",marginBottom:16,minHeight:100}}>
              {importLog.map(l=><div key={l.id} style={{color:logColors[l.type],fontSize:12,lineHeight:2.2,fontFamily:"monospace"}}>{l.msg}</div>)}
              <div style={{display:"flex",alignItems:"center",gap:10,marginTop:8}}><Spinner/><span style={{color:"#9ca3af",fontSize:12}}>Claude AI 正在分析，请稍候...</span></div>
            </div>
          </>}

          {/* ── Step 4: Done ── */}
          {step==="done"&&preview&&<>
            <div style={{background:"rgba(0,0,0,0.5)",borderRadius:12,padding:"16px 18px",marginBottom:16}}>
              {importLog.map(l=><div key={l.id} style={{color:logColors[l.type],fontSize:12,lineHeight:2.2,fontFamily:"monospace"}}>{l.msg}</div>)}
            </div>
            <div style={{background:"rgba(255,255,255,0.03)",border:"1px solid rgba(0,161,214,0.3)",borderRadius:14,padding:"16px 18px",marginBottom:18}}>
              <div style={{display:"flex",gap:8,alignItems:"center",marginBottom:8}}><PlatformBadge platform="bilibili"/><LevelBadge level={preview.level}/></div>
              <div style={{color:"#f0f0f0",fontSize:14,fontWeight:700,marginBottom:4}}>{preview.title}</div>
              <div style={{color:"#9ca3af",fontSize:12,marginBottom:10}}>{preview.titleZh}</div>
              <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>{preview.tags.map(t=><TagPill key={t} tag={t}/>)}</div>
              <div style={{color:"#6b7280",fontSize:11,marginTop:10}}>AI 生成了 {preview.subtitles.length} 条例句字幕</div>
            </div>
            <button onClick={()=>{onImported(preview);onClose();}}
              style={{width:"100%",background:"#22c55e",color:"#fff",border:"none",borderRadius:12,padding:"14px 0",fontSize:15,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>
              ✓ 加入视频库并开始学习
            </button>
          </>}
        </div>
      </div>
    </div>
  );
}

// ─── YouTube Search Modal ─────────────────────────────────────────────────────
function SearchModal({platform, apiKey, onImported, onClose}){
  const isYt=platform==="youtube";
  const accentColor=isYt?"#ff6b6b":"#00a1d6";
  const accentBg=isYt?"rgba(255,107,107,0.1)":"rgba(0,161,214,0.1)";
  const accentBorder=isYt?"rgba(255,107,107,0.3)":"rgba(0,161,214,0.3)";

  const [query,setQuery]=useState("");
  const [results,setResults]=useState([]);
  const [searching,setSearching]=useState(false);
  const [hasMore,setHasMore]=useState(false);
  const [searchErr,setSearchErr]=useState("");
  const [importing,setImporting]=useState(null);
  const [importLog,setImportLog]=useState([]);
  const [importErr,setImportErr]=useState("");
  const [preview,setPreview]=useState(null);
  const [view,setView]=useState("search");
  const inputRef=useRef();
  useEffect(()=>{setTimeout(()=>inputRef.current?.focus(),80);},[]);

  function addLog(msg,type="info"){setImportLog(l=>[...l,{msg,type,id:Date.now()+Math.random()}]);}

  async function doSearch(){
    if(!query.trim()) return;
    setSearching(true);setSearchErr("");setResults([]);
    try{
      const data=await ytSearch(query.trim(),apiKey);
      const items=(data.items||[]).filter(i=>i.id.videoId);
      const ids=items.map(i=>i.id.videoId);
      const dets=await ytDetails(ids,apiKey);
      const dm={};dets.forEach(d=>{dm[d.id]=d;});
      setResults(items.map(i=>({...i,_detail:dm[i.id.videoId]||{}})));
      setHasMore(!!data.nextPageToken);
    }catch(e){setSearchErr(e.message);}
    setSearching(false);
  }

  async function handleImport(item){
    setImporting(item.id?.videoId);setImportLog([]);setImportErr("");setPreview(null);setView("importing");
    try{
      const video=await runImportPipeline("youtube",item,apiKey,addLog);
      setPreview(video);setView("done");addLog("🎉 准备就绪！","success");
    }catch(e){setImportErr(e.message||"导入失败");setView("search");addLog(`❌ ${e.message}`,"error");}
    setImporting(null);
  }

  const logColors={info:"#9ca3af",success:"#4ade80",warn:"#f5c842",error:"#f87171"};
  const SUGGESTIONS=["日常会話 N4","JLPT N3 文法","日本語の森","NHK やさしい日本語"];

  return(
    <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.92)",zIndex:300,display:"flex",alignItems:"center",justifyContent:"center",padding:20}}>
      <div style={{background:"#0d1117",border:`1px solid ${accentBorder}`,borderRadius:22,width:"100%",maxWidth:780,maxHeight:"92vh",display:"flex",flexDirection:"column"}}>
        <div style={{padding:"16px 20px",borderBottom:"1px solid rgba(255,255,255,0.06)",display:"flex",gap:10,alignItems:"center",flexShrink:0}}>
          <div style={{background:accentBg,border:`1px solid ${accentBorder}`,borderRadius:8,padding:"4px 10px",color:accentColor,fontSize:12,fontWeight:700,flexShrink:0}}>📺 YouTube</div>
          {view!=="search"&&<button onClick={()=>{setView("search");setPreview(null);}} style={{background:"rgba(255,255,255,0.07)",border:"none",color:"#9ca3af",borderRadius:8,padding:"6px 12px",cursor:"pointer",fontSize:12,fontFamily:"inherit"}}>← 返回</button>}
          {view==="search"&&<>
            <div style={{flex:1,position:"relative",display:"flex",alignItems:"center"}}>
              <span style={{position:"absolute",left:12,color:"#6b7280",fontSize:14,pointerEvents:"none"}}>🔍</span>
              <input ref={inputRef} value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>e.key==="Enter"&&doSearch()}
                placeholder="搜索日语视频，例如：日常会話 N4..."
                style={{width:"100%",background:"rgba(255,255,255,0.05)",border:"1px solid rgba(255,255,255,0.1)",borderRadius:10,padding:"10px 14px 10px 36px",color:"#fff",fontSize:13,outline:"none",fontFamily:"inherit"}}/>
            </div>
            <button onClick={doSearch} disabled={searching||!query.trim()}
              style={{background:searching?accentBg:accentColor,color:searching?"#9ca3af":"#fff",border:"none",borderRadius:10,padding:"10px 20px",fontSize:13,fontWeight:700,cursor:searching?"not-allowed":"pointer",flexShrink:0,fontFamily:"inherit",display:"flex",alignItems:"center",gap:7}}>
              {searching?<><Spinner/>搜索中</>:"搜索"}
            </button>
          </>}
          <button onClick={onClose} style={{background:"rgba(255,255,255,0.07)",border:"none",color:"#9ca3af",width:28,height:28,borderRadius:14,cursor:"pointer",fontSize:12,flexShrink:0}}>✕</button>
        </div>

        <div style={{flex:1,overflowY:"auto",padding:view==="search"?"0":"20px"}}>
          {view==="search"&&<>
            {searchErr&&<div style={{margin:"12px 14px 0",background:"rgba(239,68,68,0.08)",border:"1px solid rgba(239,68,68,0.2)",borderRadius:9,padding:"9px 13px",color:"#f87171",fontSize:13}}>{searchErr}</div>}
            {!results.length&&!searching&&(
              <div style={{display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",padding:"44px 28px",textAlign:"center",gap:14}}>
                <div style={{fontSize:44}}>🎌</div>
                <div style={{color:"#9ca3af",fontSize:15,fontWeight:600}}>搜索 YouTube 日语视频</div>
                <div style={{fontSize:12,lineHeight:2,color:"#6b7280"}}>
                  快捷搜索：{SUGGESTIONS.map(kw=>(
                    <span key={kw} onClick={()=>{setQuery(kw);setTimeout(doSearch,50);}} style={{color:accentColor,cursor:"pointer",marginLeft:8,textDecoration:"underline"}}>#{kw}</span>
                  ))}
                </div>
              </div>
            )}
            {searching&&!results.length&&<div style={{display:"flex",alignItems:"center",justifyContent:"center",padding:44,gap:12,color:"#9ca3af"}}><Spinner/><span>搜索中...</span></div>}
            {results.length>0&&(
              <div style={{padding:"10px 10px 0"}}>
                <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(215px,1fr))",gap:11}}>
                  {results.map(item=>{
                    const id=item.id?.videoId;
                    const isImporting=importing===id;
                    const thumb=item._detail?.snippet?.thumbnails?.high?.url||item.snippet?.thumbnails?.high?.url||"";
                    const title=item._detail?.snippet?.title||item.snippet?.title||"";
                    const channel=item.snippet?.channelTitle||"";
                    const dur=parseDuration(item._detail?.contentDetails?.duration||"");
                    const views=fmtCount(item._detail?.statistics?.viewCount);
                    return(
                      <div key={id} style={{background:"rgba(255,255,255,0.03)",border:"1px solid rgba(255,255,255,0.07)",borderRadius:13,overflow:"hidden",transition:"all 0.2s"}}
                        onMouseEnter={e=>{e.currentTarget.style.border=`1px solid ${accentBorder}`;e.currentTarget.style.transform="translateY(-2px)";}}
                        onMouseLeave={e=>{e.currentTarget.style.border="1px solid rgba(255,255,255,0.07)";e.currentTarget.style.transform="none";}}>
                        <div style={{position:"relative",aspectRatio:"16/9",background:"#111"}}>
                          <img src={thumb} alt="" style={{width:"100%",height:"100%",objectFit:"cover",opacity:0.88}} onError={e=>e.target.style.opacity=0}/>
                          {dur&&<div style={{position:"absolute",bottom:5,right:5,background:"rgba(0,0,0,0.8)",color:"#fff",fontSize:10,padding:"1px 5px",borderRadius:3}}>{dur}</div>}
                        </div>
                        <div style={{padding:"9px 11px 11px"}}>
                          <div style={{color:"#f0f0f0",fontSize:11,fontWeight:600,lineHeight:1.4,marginBottom:4,overflow:"hidden",display:"-webkit-box",WebkitLineClamp:2,WebkitBoxOrient:"vertical"}}>{title}</div>
                          <div style={{display:"flex",justifyContent:"space-between",marginBottom:9}}>
                            <span style={{color:"#6b7280",fontSize:10,overflow:"hidden",whiteSpace:"nowrap",textOverflow:"ellipsis",maxWidth:"65%"}}>{channel}</span>
                            {views&&<span style={{color:"#6b7280",fontSize:10}}>▶ {views}</span>}
                          </div>
                          <button onClick={()=>handleImport(item)} disabled={!!importing}
                            style={{width:"100%",background:isImporting?accentBg:!!importing?"rgba(255,255,255,0.03)":accentBg,border:`1px solid ${isImporting?accentColor:!!importing?"rgba(255,255,255,0.06)":accentBorder}`,color:isImporting?accentColor:!!importing?"#4b5563":accentColor,borderRadius:7,padding:"7px 0",fontSize:11,fontWeight:700,cursor:!!importing?"not-allowed":"pointer",fontFamily:"inherit",display:"flex",alignItems:"center",justifyContent:"center",gap:5}}>
                            {isImporting?<><Spinner/>处理中...</>:"＋ 导入学习"}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </>}
          {(view==="importing"||view==="done")&&<div>
            <div style={{background:"rgba(0,0,0,0.5)",borderRadius:12,padding:"13px 16px",marginBottom:14,minHeight:70}}>
              {importLog.map(l=><div key={l.id} style={{color:logColors[l.type],fontSize:12,lineHeight:2,fontFamily:"monospace"}}>{l.msg}</div>)}
              {view==="importing"&&<div style={{display:"flex",alignItems:"center",gap:9,marginTop:4}}><Spinner/><span style={{color:"#9ca3af",fontSize:12}}>处理中，请稍候...</span></div>}
            </div>
            {importErr&&<div style={{background:"rgba(239,68,68,0.08)",border:"1px solid rgba(239,68,68,0.2)",borderRadius:9,padding:"9px 13px",color:"#f87171",fontSize:13,marginBottom:14}}>❌ {importErr}</div>}
            {preview&&<>
              <div style={{background:"rgba(255,255,255,0.03)",border:`1px solid ${accentBorder}`,borderRadius:14,overflow:"hidden",marginBottom:16}}>
                <div style={{display:"flex",gap:13,padding:14}}>
                  {preview.thumbnail&&<img src={preview.thumbnail} alt="" style={{width:100,height:56,objectFit:"cover",borderRadius:7,flexShrink:0}} onError={e=>e.target.style.display="none"}/>}
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{display:"flex",gap:6,alignItems:"center",marginBottom:5}}><PlatformBadge platform={preview.platform}/><LevelBadge level={preview.level}/></div>
                    <div style={{color:"#f0f0f0",fontSize:13,fontWeight:700,lineHeight:1.4,marginBottom:3}}>{preview.title}</div>
                    <div style={{color:"#9ca3af",fontSize:11}}>{preview.titleZh} · {preview.subtitles.length}条字幕</div>
                  </div>
                </div>
                {preview.tags.length>0&&<div style={{padding:"8px 14px",borderTop:"1px solid rgba(255,255,255,0.05)",display:"flex",gap:5,flexWrap:"wrap"}}>{preview.tags.map(t=><TagPill key={t} tag={t}/>)}</div>}
              </div>
              <button onClick={()=>{onImported(preview);onClose();}} style={{width:"100%",background:"#22c55e",color:"#fff",border:"none",borderRadius:11,padding:"12px 0",fontSize:14,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>✓ 加入视频库并开始学习</button>
            </>}
          </div>}
        </div>
      </div>
    </div>
  );
}
// ─── Review Panel ─────────────────────────────────────────────────────────────
function ReviewPanel({saved,onClose}){
  const due=saved.filter(i=>new Date(i.nextReview)<=new Date());
  const [done,setDone]=useState([]);
  const [revealed,setRevealed]=useState(false);
  const remaining=due.filter(d=>!done.includes(d.id));
  const current=remaining[0];
  return(
    <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.9)",zIndex:200,display:"flex",alignItems:"center",justifyContent:"center",padding:20}}>
      <div style={{background:"#0f1117",border:"1px solid rgba(245,200,66,0.2)",borderRadius:22,padding:36,maxWidth:500,width:"100%"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:20}}>
          <div>
            <div style={{color:"#f5c842",fontSize:10,letterSpacing:3,textTransform:"uppercase",marginBottom:3}}>艾宾浩斯复习</div>
            <div style={{color:"#fff",fontSize:18,fontWeight:800}}>今日复习</div>
          </div>
          <button onClick={onClose} style={{background:"rgba(255,255,255,0.07)",border:"none",color:"#9ca3af",width:30,height:30,borderRadius:15,cursor:"pointer"}}>✕</button>
        </div>
        <div style={{background:"rgba(255,255,255,0.06)",borderRadius:6,height:4,marginBottom:24,overflow:"hidden"}}>
          <div style={{height:"100%",background:"#f5c842",borderRadius:6,width:`${due.length?(done.length/due.length)*100:100}%`,transition:"width 0.4s"}}/>
        </div>
        {remaining.length===0?(
          <div style={{textAlign:"center",padding:"16px 0"}}>
            <div style={{fontSize:48,marginBottom:14}}>🎉</div>
            <div style={{color:"#f5c842",fontSize:18,fontWeight:700,marginBottom:6}}>今日全部完成！</div>
            <div style={{color:"#9ca3af",fontSize:13}}>共复习了 {done.length} 条，明天再见！</div>
          </div>
        ):<>
          <div style={{background:"rgba(255,200,100,0.04)",border:"1px solid rgba(255,200,100,0.1)",borderRadius:14,padding:24,textAlign:"center",marginBottom:18}}>
            <div style={{color:"#4b5563",fontSize:11,marginBottom:10}}>来自：{current?.videoTitle||"未知"}</div>
            <div style={{color:"#f5f5f5",fontSize:current?.type==="word"?38:19,lineHeight:1.8,marginBottom:14,fontWeight:current?.type==="word"?700:400}}>{current?.text}</div>
            {revealed&&<div style={{color:"#9ca3af",fontSize:14,borderTop:"1px solid rgba(255,255,255,0.07)",paddingTop:14}}>{current?.zh||"（无翻译）"}</div>}
          </div>
          <div style={{display:"flex",gap:10,marginBottom:12}}>
            {!revealed
              ?<button onClick={()=>setRevealed(true)} style={{flex:1,background:"#f5c842",color:"#080b12",border:"none",borderRadius:11,padding:13,fontSize:14,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>显示翻译</button>
              :<><button onClick={()=>{setDone(d=>[...d,current.id]);setRevealed(false);}} style={{flex:1,background:"#22c55e",color:"#fff",border:"none",borderRadius:11,padding:12,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>✓ 记住了</button>
                 <button onClick={()=>setRevealed(false)} style={{flex:1,background:"rgba(239,68,68,0.1)",color:"#ef4444",border:"1px solid rgba(239,68,68,0.2)",borderRadius:11,padding:12,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>再复习</button></>
            }
          </div>
          <div style={{textAlign:"center",color:"#6b7280",fontSize:11}}>剩余 <span style={{color:"#f5c842",fontWeight:700}}>{remaining.length}</span> 条 · 间隔 {REVIEW_INTERVALS.join("→")} 天</div>
        </>}
      </div>
    </div>
  );
}

// ─── Video Player ─────────────────────────────────────────────────────────────
const MODES=[
  {id:"free",  emoji:"🎬",label:"自由看",  desc:"正常观看，随意收藏生词"},
  {id:"shadow",emoji:"🔁",label:"跟读练习",desc:"点任意字幕→自动循环那句"},
  {id:"pause", emoji:"⏸️",label:"逐句练习",desc:"每句结束自动暂停等你跟读"},
];

function VideoPage({video,saved,onSave,onBack}){
  const playerDivRef=useRef(null);
  const playerRef=useRef(null);
  const loopRef=useRef(null);
  const recorderRef=useRef(null);
  const recChunksRef=useRef([]);
  const subListRef=useRef(null);
  const pauseGuardRef=useRef(false);

  const [ytReady,setYtReady]=useState(false);
  const [currentTime,setCurrentTime]=useState(0);
  const [isPlaying,setIsPlaying]=useState(false);
  const [mode,setMode]=useState("free");
  const [hideSubs,setHideSubs]=useState(false);
  const [activeSubId,setActiveSubId]=useState(null);
  const [pausedSub,setPausedSub]=useState(null);
  const [recording,setRecording]=useState(false);
  const [myAudios,setMyAudios]=useState({});
  const [savedAnim,setSavedAnim]=useState(null);
  const [activeTab,setActiveTab]=useState("subtitles");

  const isSaved=t=>saved.some(s=>s.text===t);
  const currentSub=video.subtitles.find(s=>currentTime>=s.start&&currentTime<s.end);
  const isYt=video.platform==="youtube";

  // Load YouTube IFrame API
  useEffect(()=>{
    if(!isYt) return; // Bilibili uses plain iframe
    function init(){
      if(!playerDivRef.current) return;
      playerRef.current=new window.YT.Player(playerDivRef.current,{
        videoId:video.youtubeId,width:"100%",height:"100%",
        playerVars:{rel:0,modestbranding:1,cc_load_policy:0,iv_load_policy:3,fs:1},
        events:{
          onReady:()=>setYtReady(true),
          onStateChange:e=>setIsPlaying(e.data===window.YT.PlayerState.PLAYING),
        },
      });
    }
    if(window.YT?.Player){init();}
    else{window.onYouTubeIframeAPIReady=init;if(!document.querySelector('script[src*="youtube.com/iframe_api"]')){const t=document.createElement("script");t.src="https://www.youtube.com/iframe_api";document.head.appendChild(t);}}
    return()=>{try{playerRef.current?.destroy?.();}catch(_){}};
  },[video.youtubeId,isYt]);

  // Poll time (YouTube only)
  useEffect(()=>{
    if(!ytReady||!isYt) return;
    const iv=setInterval(()=>{try{setCurrentTime(playerRef.current?.getCurrentTime?.()||0);}catch(_){}},150);
    return()=>clearInterval(iv);
  },[ytReady,isYt]);

  // Mode logic
  useEffect(()=>{
    if(!ytReady||!playerRef.current||!isYt) return;
    if(mode==="shadow"&&loopRef.current){
      const{start,end}=loopRef.current;
      if(currentTime>=end-0.15){playerRef.current.seekTo(start,true);return;}
    }
    if(mode==="pause"&&currentSub&&isPlaying&&!pauseGuardRef.current){
      if(currentTime>=currentSub.end-0.2){
        pauseGuardRef.current=true;
        playerRef.current.pauseVideo();
        setPausedSub(currentSub);
        setTimeout(()=>{pauseGuardRef.current=false;},1500);
      }
    }
  },[currentTime,mode,currentSub,isPlaying,ytReady,isYt]);

  // Highlight & scroll
  useEffect(()=>{
    if(!currentSub) return;
    setActiveSubId(currentSub.id);
    document.getElementById(`sub_${currentSub.id}`)?.scrollIntoView({behavior:"smooth",block:"nearest"});
  },[currentSub?.id]);

  function jumpToSub(sub){
    if(!ytReady||!playerRef.current||!isYt) return;
    if(mode==="shadow") loopRef.current={start:sub.start,end:sub.end};
    playerRef.current.seekTo(sub.start,true);
    playerRef.current.playVideo();
    setPausedSub(null);pauseGuardRef.current=false;
  }
  function goNext(){
    if(!pausedSub||!ytReady||!isYt) return;
    const idx=video.subtitles.findIndex(s=>s.id===pausedSub.id);
    const next=video.subtitles[idx+1];
    if(next){playerRef.current.seekTo(next.start,true);playerRef.current.playVideo();}
    else playerRef.current.playVideo();
    setPausedSub(null);pauseGuardRef.current=false;
  }
  function playOriginalClip(sub){
    if(!ytReady||!isYt) return;
    playerRef.current.seekTo(sub.start,true);playerRef.current.playVideo();
    setTimeout(()=>{try{playerRef.current.pauseVideo();}catch(_){};},(sub.end-sub.start+0.3)*1000);
  }
  async function startRecording(subId){
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:true});
      recChunksRef.current=[];
      const recorder=new MediaRecorder(stream);
      recorder.ondataavailable=e=>recChunksRef.current.push(e.data);
      recorder.onstop=()=>{
        const blob=new Blob(recChunksRef.current,{type:"audio/webm"});
        setMyAudios(a=>({...a,[subId]:blob}));
        stream.getTracks().forEach(t=>t.stop());
      };
      recorderRef.current=recorder;recorder.start();setRecording(subId);
    }catch(_){alert("请在浏览器中允许麦克风权限");}
  }
  function stopRecording(){if(recorderRef.current?.state==="recording")recorderRef.current.stop();setRecording(false);}
  function playMyAudio(subId){const blob=myAudios[subId];if(blob)new Audio(URL.createObjectURL(blob)).play();}
  function handleSave(text,zh,type){
    if(isSaved(text)) return;
    setSavedAnim(text);
    onSave({id:`${Date.now()}_${Math.random()}`,text,zh,type,videoId:video.id,videoTitle:video.title,reviewCount:0,nextReview:getNextReview(0),savedAt:new Date().toISOString()});
    setTimeout(()=>setSavedAnim(null),900);
  }

  const videoSaved=saved.filter(s=>s.videoId===video.id);
  const focusSub=pausedSub||(mode!=="free"?currentSub:null);
  const accentColor=isYt?"#ff6b6b":"#00a1d6";

  return(
    <div style={{minHeight:"100vh",background:"#080b12",fontFamily:"'Noto Sans JP',sans-serif",display:"flex",flexDirection:"column"}}>
      {/* Header */}
      <div style={{borderBottom:"1px solid rgba(255,255,255,0.06)",padding:"11px 18px",display:"flex",alignItems:"center",gap:11,flexShrink:0}}>
        <button onClick={onBack} style={{background:"rgba(255,255,255,0.07)",border:"1px solid rgba(255,255,255,0.1)",color:"#c9d1d9",borderRadius:8,padding:"6px 13px",cursor:"pointer",fontSize:13,fontFamily:"inherit",flexShrink:0}}>← 返回</button>
        <PlatformBadge platform={video.platform}/>
        <div style={{flex:1,minWidth:0}}>
          <div style={{color:"#f0f0f0",fontSize:13,fontWeight:700,overflow:"hidden",whiteSpace:"nowrap",textOverflow:"ellipsis"}}>{video.title}</div>
          <div style={{color:"#6b7280",fontSize:11}}>{video.titleZh}</div>
        </div>
        <LevelBadge level={video.level} size="md"/>
        {/* Only show subtitle cover for YouTube (can't control Bilibili iframe) */}
        {isYt&&<button onClick={()=>setHideSubs(h=>!h)}
          style={{background:hideSubs?"rgba(245,200,66,0.12)":"rgba(255,255,255,0.05)",border:hideSubs?"1px solid rgba(245,200,66,0.4)":"1px solid rgba(255,255,255,0.1)",color:hideSubs?"#f5c842":"#9ca3af",borderRadius:8,padding:"6px 12px",cursor:"pointer",fontSize:12,fontWeight:600,fontFamily:"inherit",flexShrink:0,transition:"all 0.2s"}}>
          {hideSubs?"🙈 已遮挡字幕":"👁️ 遮挡原字幕"}
        </button>}
      </div>

      <div style={{flex:1,display:"flex",overflow:"hidden"}}>
        {/* Left */}
        <div style={{flex:1,display:"flex",flexDirection:"column",padding:16,gap:12,minWidth:0,overflowY:"auto"}}>
          {/* Video */}
          <div style={{position:"relative",borderRadius:12,overflow:"hidden",background:"#000",aspectRatio:"16/9"}}>
            {isYt
              ?<div ref={playerDivRef} style={{width:"100%",height:"100%"}}/>
              :<iframe src={`https://player.bilibili.com/player.html?bvid=${video.bvid}&page=1&high_quality=1&danmaku=0&autoplay=0`}
                  style={{width:"100%",height:"100%",border:"none",display:"block"}} allowFullScreen allow="autoplay"/>
            }
            {hideSubs&&isYt&&<div style={{position:"absolute",bottom:0,left:0,right:0,height:"18%",background:"#000",zIndex:10,pointerEvents:"none"}}/>}
          </div>

          {/* Mode selector */}
          <div>
            <div style={{color:"#6b7280",fontSize:11,letterSpacing:1,marginBottom:9}}>选择学习模式</div>
            <div style={{display:"flex",gap:9}}>
              {MODES.map(m=>(
                <button key={m.id} onClick={()=>{setMode(m.id);loopRef.current=null;setPausedSub(null);pauseGuardRef.current=false;}}
                  style={{flex:1,background:mode===m.id?"rgba(245,200,66,0.08)":"rgba(255,255,255,0.03)",border:mode===m.id?"2px solid rgba(245,200,66,0.45)":"1px solid rgba(255,255,255,0.07)",borderRadius:12,padding:"11px 6px",cursor:"pointer",transition:"all 0.2s",textAlign:"center",fontFamily:"inherit"}}>
                  <div style={{fontSize:20,marginBottom:4}}>{m.emoji}</div>
                  <div style={{color:mode===m.id?"#f5c842":"#e5e7eb",fontSize:12,fontWeight:700,marginBottom:2}}>{m.label}</div>
                  <div style={{color:"#6b7280",fontSize:10,lineHeight:1.4}}>{m.desc}</div>
                </button>
              ))}
            </div>
          </div>

          {/* Focus card */}
          {mode!=="free"&&focusSub&&(
            <div style={{background:"rgba(245,200,66,0.05)",border:"2px solid rgba(245,200,66,0.25)",borderRadius:14,padding:18}}>
              <div style={{color:"#f5c842",fontSize:11,letterSpacing:1,marginBottom:10}}>
                {mode==="shadow"?"🔁 正在循环这句":"⏸️ 请跟着读这句话"}
              </div>
              <div style={{color:"#f5f5f5",fontSize:19,lineHeight:1.9,marginBottom:7}}>{focusSub.ja}</div>
              <div style={{color:"#9ca3af",fontSize:13,marginBottom:16}}>{focusSub.zh}</div>
              <div style={{display:"flex",gap:9,flexWrap:"wrap"}}>
                {isYt&&<button onClick={()=>playOriginalClip(focusSub)} style={{background:"rgba(255,255,255,0.07)",border:"1px solid rgba(255,255,255,0.12)",color:"#e5e7eb",borderRadius:10,padding:"10px 16px",cursor:"pointer",fontSize:12,fontFamily:"inherit",display:"flex",alignItems:"center",gap:7}}>🔊 听原声</button>}
                {recording===focusSub.id
                  ?<button onClick={stopRecording} style={{background:"rgba(239,68,68,0.15)",border:"2px solid #ef4444",color:"#ef4444",borderRadius:10,padding:"10px 16px",cursor:"pointer",fontSize:12,fontFamily:"inherit",display:"flex",alignItems:"center",gap:7,animation:"pulse 1s infinite"}}>⏹️ 停止录音</button>
                  :<button onClick={()=>startRecording(focusSub.id)} style={{background:myAudios[focusSub.id]?"rgba(34,197,94,0.1)":"rgba(245,200,66,0.1)",border:`1px solid ${myAudios[focusSub.id]?"rgba(34,197,94,0.35)":"rgba(245,200,66,0.3)"}`,color:myAudios[focusSub.id]?"#22c55e":"#f5c842",borderRadius:10,padding:"10px 16px",cursor:"pointer",fontSize:12,fontFamily:"inherit",display:"flex",alignItems:"center",gap:7}}>🎙️ {myAudios[focusSub.id]?"重录":"跟着读"}</button>
                }
                {myAudios[focusSub.id]&&<button onClick={()=>playMyAudio(focusSub.id)} style={{background:"rgba(167,139,250,0.1)",border:"1px solid rgba(167,139,250,0.3)",color:"#a78bfa",borderRadius:10,padding:"10px 16px",cursor:"pointer",fontSize:12,fontFamily:"inherit",display:"flex",alignItems:"center",gap:7}}>🎧 听自己</button>}
                {mode==="pause"&&pausedSub&&<button onClick={goNext} style={{background:"#f5c842",color:"#080b12",border:"none",borderRadius:10,padding:"10px 20px",cursor:"pointer",fontSize:12,fontWeight:700,fontFamily:"inherit",marginLeft:"auto"}}>下一句 →</button>}
              </div>
            </div>
          )}

          {mode==="free"&&<div style={{background:"rgba(255,255,255,0.02)",border:"1px solid rgba(255,255,255,0.05)",borderRadius:10,padding:"11px 15px",color:"#6b7280",fontSize:12,lineHeight:1.8}}>
            💡 点击右侧字幕中带虚线的词收藏生词，点 ☆ 收藏整句，系统会自动安排复习时间
          </div>}
          {mode==="shadow"&&!focusSub&&<div style={{background:`rgba(${isYt?"255,107,107":"0,161,214"},0.05)`,border:`1px solid rgba(${isYt?"255,107,107":"0,161,214"},0.15)`,borderRadius:10,padding:"11px 15px",color:"#9ca3af",fontSize:12,lineHeight:1.8}}>
            👉 {isYt?"点击右侧任意一句字幕，视频会跳到那句并自动循环":"B站视频请手动点击进度条跳转，再点右侧字幕标记当前学习句"}
          </div>}
        </div>

        {/* Right: subtitles */}
        <div style={{width:390,borderLeft:"1px solid rgba(255,255,255,0.06)",display:"flex",flexDirection:"column",flexShrink:0}}>
          <div style={{display:"flex",flexShrink:0}}>
            {[["subtitles",`字幕 (${video.subtitles.length})`],["saved",`已收藏 (${videoSaved.length})`]].map(([id,label])=>(
              <button key={id} onClick={()=>setActiveTab(id)}
                style={{flex:1,padding:"12px 0",background:"transparent",border:"none",borderBottom:activeTab===id?"2px solid #f5c842":"2px solid transparent",color:activeTab===id?"#f5c842":"#6b7280",fontSize:13,fontWeight:600,cursor:"pointer",fontFamily:"inherit"}}>
                {label}
              </button>
            ))}
          </div>
          <div ref={subListRef} style={{flex:1,overflowY:"auto",padding:11}}>
            {activeTab==="subtitles"&&video.subtitles.map(sub=>{
              const isActive=sub.id===activeSubId;
              const isLooping=mode==="shadow"&&loopRef.current?.start===sub.start;
              return(
                <div key={sub.id} id={`sub_${sub.id}`}
                  onClick={()=>jumpToSub(sub)}
                  style={{background:isActive?"rgba(245,200,66,0.07)":"rgba(255,255,255,0.02)",border:isActive?"1px solid rgba(245,200,66,0.35)":"1px solid rgba(255,255,255,0.05)",borderRadius:11,padding:"11px 13px",marginBottom:7,cursor:mode!=="free"?"pointer":"default",transition:"all 0.2s"}}>
                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:7}}>
                    <div style={{display:"flex",alignItems:"center",gap:6}}>
                      <span style={{color:"#4b5563",fontSize:10,fontFamily:"monospace"}}>{secToTime(sub.start)}</span>
                      {isLooping&&<span style={{background:"rgba(245,200,66,0.18)",color:"#f5c842",fontSize:9,padding:"1px 5px",borderRadius:3,fontWeight:700}}>🔁循环中</span>}
                      {isActive&&!isLooping&&<span style={{background:"rgba(34,197,94,0.13)",color:"#22c55e",fontSize:9,padding:"1px 5px",borderRadius:3}}>▶当前</span>}
                    </div>
                    <button onClick={e=>{e.stopPropagation();handleSave(sub.ja,sub.zh,"sentence");}}
                      style={{background:isSaved(sub.ja)?"rgba(245,200,66,0.12)":"rgba(255,255,255,0.04)",border:"none",color:isSaved(sub.ja)?"#f5c842":"#6b7280",borderRadius:5,padding:"2px 8px",fontSize:11,cursor:"pointer",fontFamily:"inherit",transform:savedAnim===sub.ja?"scale(1.15)":"scale(1)",transition:"all 0.2s"}}>
                      {isSaved(sub.ja)?"★":"☆"}
                    </button>
                  </div>
                  <div style={{display:"flex",flexWrap:"wrap",gap:2,marginBottom:7,lineHeight:1.9,fontSize:15}}>
                    {sub.words?.length>0
                      ?sub.words.map((w,wi)=>(
                          <span key={wi} onClick={e=>{e.stopPropagation();handleSave(w,"","word");}}
                            style={{color:isSaved(w)?"#f5c842":"#f0f0f0",background:isSaved(w)?"rgba(245,200,66,0.07)":"transparent",borderBottom:"1px dashed rgba(245,200,66,0.3)",borderRadius:3,padding:"0 2px",cursor:"pointer",transition:"color 0.15s",fontWeight:isSaved(w)?700:400}}
                            onMouseEnter={e=>{if(!isSaved(w))e.target.style.color="#f5c842";}}
                            onMouseLeave={e=>{if(!isSaved(w))e.target.style.color="#f0f0f0";}}>
                            {w}
                          </span>
                        ))
                      :<span style={{color:"#f0f0f0"}}>{sub.ja}</span>
                    }
                  </div>
                  <div style={{color:"#9ca3af",fontSize:13,lineHeight:1.6}}>{sub.zh}</div>
                  {mode!=="free"&&<div style={{color:"rgba(245,200,66,0.2)",fontSize:9,marginTop:5,textAlign:"right"}}>{mode==="shadow"?"点击→循环这句":"点击→跳到这句"}</div>}
                </div>
              );
            })}
            {activeTab==="saved"&&(
              videoSaved.length===0
                ?<div style={{textAlign:"center",padding:44,color:"#4b5563"}}><div style={{fontSize:30,marginBottom:11}}>📚</div><div>还没有收藏内容</div><div style={{fontSize:11,marginTop:7,lineHeight:1.8}}>点击字幕里的词收藏生词<br/>点 ☆ 收藏整句话</div></div>
                :videoSaved.map(item=>(
                    <div key={item.id} style={{background:"rgba(255,255,255,0.03)",border:"1px solid rgba(255,255,255,0.06)",borderRadius:11,padding:11,marginBottom:7}}>
                      <div style={{display:"flex",justifyContent:"space-between",marginBottom:5}}>
                        <span style={{background:item.type==="word"?"rgba(167,139,250,0.18)":"rgba(245,200,66,0.1)",color:item.type==="word"?"#a78bfa":"#f5c842",borderRadius:4,padding:"1px 6px",fontSize:10}}>{item.type==="word"?"単語":"例文"}</span>
                        <span style={{color:"#4b5563",fontSize:10}}>下次：{new Date(item.nextReview).toLocaleDateString("zh-CN")}</span>
                      </div>
                      <div style={{color:"#f0f0f0",fontSize:item.type==="word"?21:13,marginBottom:item.zh?3:0}}>{item.text}</div>
                      {item.zh&&<div style={{color:"#9ca3af",fontSize:11}}>{item.zh}</div>}
                    </div>
                  ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Demo data ────────────────────────────────────────────────────────────────
const DEMO_VIDEOS=[
  {id:"demo_yt",platform:"youtube",youtubeId:"dQw4w9WgXcQ",title:"日本のコンビニ文化",titleZh:"日本便利店文化（示例）",level:"N4",tags:["日常生活","购物","文化"],duration:"8:32",thumbnail:"https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg",description:"示例视频",subtitles:[
    {id:"s0",start:0,end:5,ja:"日本のコンビニは、毎日の生活に欠かせない存在です。",zh:"日本便利店是日常生活中不可或缺的存在。",words:["コンビニ","毎日","生活","欠かせない","存在"]},
    {id:"s1",start:5,end:11,ja:"24時間営業で、いつでも好きなものが買えます。",zh:"24小时营业，随时都能买到喜欢的东西。",words:["24時間","営業","いつでも","買えます"]},
    {id:"s2",start:11,end:17,ja:"おにぎりやサンドイッチなど、食べ物の種類も豊富です。",zh:"饭团、三明治等，食物种类也非常丰富。",words:["おにぎり","サンドイッチ","種類","豊富"]},
  ]},
  {id:"demo_bili",platform:"bilibili",bvid:"BV1GJ411x7h7",title:"日本語日常会話100句",titleZh:"日语日常对话100句（示例）",level:"N5",tags:["日常","入门","会话"],duration:"12:30",thumbnail:"https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg",description:"B站示例视频",subtitles:[
    {id:"s0",start:0,end:6,ja:"はじめまして、私は中国から来ました。",zh:"你好，我来自中国。",words:["はじめまして","私","中国","来る"]},
    {id:"s1",start:6,end:12,ja:"日本語を勉強しています。よろしくお願いします。",zh:"我正在学日语，请多关照。",words:["日本語","勉強","よろしく","お願いします"]},
    {id:"s2",start:12,end:18,ja:"今日はいい天気ですね。どこへ行きますか？",zh:"今天天气真好啊，你要去哪里呢？",words:["今日","天気","どこ","行く"]},
  ]},
];

// ─── Home Page ────────────────────────────────────────────────────────────────
function VideoCard({video,onClick}){
  const isYt=video.platform==="youtube";
  return(
    <div onClick={onClick}
      style={{background:"rgba(255,255,255,0.03)",border:"1px solid rgba(255,255,255,0.07)",borderRadius:14,overflow:"hidden",cursor:"pointer",transition:"all 0.22s"}}
      onMouseEnter={e=>{e.currentTarget.style.border=`1px solid ${isYt?"rgba(255,107,107,0.35)":"rgba(0,161,214,0.35)"}`;e.currentTarget.style.transform="translateY(-3px)";e.currentTarget.style.boxShadow="0 16px 36px rgba(0,0,0,0.4)";}}
      onMouseLeave={e=>{e.currentTarget.style.border="1px solid rgba(255,255,255,0.07)";e.currentTarget.style.transform="none";e.currentTarget.style.boxShadow="none";}}>
      <div style={{position:"relative",aspectRatio:"16/9",background:"#111"}}>
        <img src={video.thumbnail} alt="" style={{width:"100%",height:"100%",objectFit:"cover",opacity:0.85}} onError={e=>e.target.style.display="none"}/>
        <div style={{position:"absolute",inset:0,background:"linear-gradient(to top,rgba(0,0,0,0.55) 0%,transparent 55%)"}}/>
        <div style={{position:"absolute",bottom:8,left:8,display:"flex",gap:5}}><LevelBadge level={video.level}/></div>
        <div style={{position:"absolute",bottom:8,right:8,background:"rgba(0,0,0,0.75)",color:"#fff",fontSize:10,padding:"2px 6px",borderRadius:3}}>{video.duration}</div>
        <div style={{position:"absolute",top:8,left:8}}><PlatformBadge platform={video.platform}/></div>
        {video.importedAt&&<div style={{position:"absolute",top:8,right:8,background:"rgba(34,197,94,0.85)",color:"#fff",fontSize:9,padding:"2px 6px",borderRadius:3,fontWeight:600}}>✓ 已导入</div>}
      </div>
      <div style={{padding:"11px 14px"}}>
        <div style={{color:"#f0f0f0",fontSize:13,fontWeight:700,lineHeight:1.4,marginBottom:3}}>{video.title}</div>
        <div style={{color:"#6b7280",fontSize:11,marginBottom:8}}>{video.titleZh}</div>
        <div style={{display:"flex",gap:4,flexWrap:"wrap"}}>{video.tags.slice(0,4).map(t=><TagPill key={t} tag={t}/>)}</div>
      </div>
    </div>
  );
}

function PlatformSection({title,icon,color,bgColor,borderColor,desc,videos,onSelectVideo,onSearch,ctaLabel,ctaBadge}){
  return(
    <div style={{marginBottom:52}}>
      {/* Section header */}
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:18,paddingBottom:14,borderBottom:`1px solid ${borderColor}`}}>
        <div style={{display:"flex",alignItems:"center",gap:12}}>
          <div style={{fontSize:28}}>{icon}</div>
          <div>
            <div style={{display:"flex",alignItems:"center",gap:8}}>
              <span style={{color:"#fff",fontSize:18,fontWeight:800}}>{title}</span>
              {ctaBadge}
            </div>
            <div style={{color:"#6b7280",fontSize:12,marginTop:2}}>{desc}</div>
          </div>
        </div>
        <button onClick={onSearch}
          style={{background:bgColor,border:`1px solid ${borderColor}`,color:color,borderRadius:10,padding:"9px 20px",cursor:"pointer",fontSize:13,fontWeight:700,fontFamily:"inherit",display:"flex",alignItems:"center",gap:7,transition:"all 0.2s",flexShrink:0}}
          onMouseEnter={e=>{e.currentTarget.style.opacity="0.8";}}
          onMouseLeave={e=>{e.currentTarget.style.opacity="1";}}>
          🔍 {ctaLabel}
        </button>
      </div>

      {/* Grid */}
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(260px,1fr))",gap:16}}>
        {/* Add card */}
        <div onClick={onSearch}
          style={{background:bgColor,border:`2px dashed ${borderColor}`,borderRadius:14,minHeight:190,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:12,cursor:"pointer",transition:"all 0.2s"}}
          onMouseEnter={e=>{e.currentTarget.style.opacity="0.75";}}
          onMouseLeave={e=>{e.currentTarget.style.opacity="1";}}>
          <div style={{fontSize:34,opacity:0.7}}>＋</div>
          <div style={{color:color,fontSize:13,fontWeight:700}}>{ctaLabel}</div>
        </div>
        {videos.map(v=><VideoCard key={v.id} video={v} onClick={()=>onSelectVideo(v)}/>)}
      </div>
    </div>
  );
}

function HomePage({videos,saved,apiKey,onSelectVideo,onReview,onSearchYt,onSearchBili,onSettings}){
  const dueCount=saved.filter(i=>new Date(i.nextReview)<=new Date()).length;
  const ytVideos=videos.filter(v=>v.platform==="youtube");
  const biliVideos=videos.filter(v=>v.platform==="bilibili");
  return(
    <div style={{minHeight:"100vh",background:"#080b12",fontFamily:"'Noto Sans JP',sans-serif"}}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;700;900&display=swap');
        *{box-sizing:border-box;}
        ::-webkit-scrollbar{width:4px}::-webkit-scrollbar-thumb{background:rgba(255,255,255,0.1);border-radius:2px}
        @keyframes spin{to{transform:rotate(360deg)}}
        @keyframes pulse{0%,100%{box-shadow:0 0 0 0 rgba(245,200,66,0.3)}50%{box-shadow:0 0 0 7px rgba(245,200,66,0)}}
      `}</style>

      {/* Header */}
      <header style={{borderBottom:"1px solid rgba(255,255,255,0.06)",background:"rgba(8,11,18,0.98)",backdropFilter:"blur(20px)",position:"sticky",top:0,zIndex:50,padding:"0 28px",display:"flex",alignItems:"center",height:60,gap:14}}>
        <div style={{display:"flex",alignItems:"center",gap:9,flex:1}}>
          <div style={{fontSize:24,fontWeight:900,color:"#f5c842",lineHeight:1}}>語</div>
          <div>
            <div style={{color:"#fff",fontSize:14,fontWeight:800,lineHeight:1}}>ShadowJP</div>
            <div style={{color:"#4b5563",fontSize:9,letterSpacing:2}}>日本語跟読プラットフォーム</div>
          </div>
        </div>
        <div style={{display:"flex",gap:9,alignItems:"center"}}>
          {dueCount>0&&<button onClick={onReview} style={{background:"rgba(245,200,66,0.11)",border:"1px solid rgba(245,200,66,0.28)",color:"#f5c842",borderRadius:9,padding:"7px 14px",cursor:"pointer",fontSize:12,fontWeight:600,display:"flex",alignItems:"center",gap:7,animation:"pulse 2s infinite",fontFamily:"inherit"}}>
            <span style={{background:"#f5c842",color:"#080b12",borderRadius:"50%",width:17,height:17,display:"inline-flex",alignItems:"center",justifyContent:"center",fontSize:9,fontWeight:900}}>{dueCount}</span>今日复习
          </button>}
          <button onClick={onSettings} style={{background:"rgba(255,255,255,0.06)",border:"1px solid rgba(255,255,255,0.1)",color:"#9ca3af",borderRadius:9,padding:"7px 12px",cursor:"pointer",fontSize:13,fontFamily:"inherit"}}>⚙ 设置</button>
        </div>
      </header>

      {/* Hero */}
      <div style={{padding:"44px 28px 32px",background:"radial-gradient(ellipse 80% 45% at 50% -5%,rgba(245,200,66,0.06) 0%,transparent 68%)"}}>
        <div style={{maxWidth:680}}>
          <div style={{color:"#f5c842",fontSize:10,letterSpacing:4,textTransform:"uppercase",marginBottom:12,fontWeight:600}}>YouTube · B站 · AI翻译 · 艾宾浩斯复习</div>
          <h1 style={{color:"#fff",fontSize:36,fontWeight:900,lineHeight:1.2,margin:"0 0 12px",letterSpacing:-0.5}}>跟着真实视频<br/><span style={{color:"#f5c842"}}>学地道日语</span></h1>
          <p style={{color:"#9ca3af",fontSize:14,lineHeight:1.8,margin:0}}>YouTube（需VPN）和 B站 双平台，三种跟读模式，AI自动翻译字幕，生词收藏后按艾宾浩斯曲线智能复习</p>
        </div>
      </div>

      {/* Stats */}
      <div style={{padding:"0 28px 28px",display:"flex",gap:11,flexWrap:"wrap"}}>
        {[
          {label:"YouTube视频",value:ytVideos.length,icon:"📺",color:"#ff6b6b"},
          {label:"B站视频",value:biliVideos.length,icon:"📺",color:"#00a1d6"},
          {label:"已收藏生词",value:saved.length,icon:"⭐",color:"#f5c842"},
          {label:"今日待复习",value:dueCount,icon:"📖",color:"#f5c842",hi:dueCount>0},
        ].map(s=>(
          <div key={s.label} style={{background:s.hi?"rgba(245,200,66,0.07)":"rgba(255,255,255,0.03)",border:s.hi?"1px solid rgba(245,200,66,0.22)":"1px solid rgba(255,255,255,0.06)",borderRadius:11,padding:"12px 18px",minWidth:105}}>
            <div style={{fontSize:16,marginBottom:4}}>{s.icon}</div>
            <div style={{color:s.hi?"#f5c842":s.color||"#fff",fontSize:20,fontWeight:800}}>{s.value}</div>
            <div style={{color:"#6b7280",fontSize:10}}>{s.label}</div>
          </div>
        ))}
      </div>

      {/* Two platform sections */}
      <div style={{padding:"0 28px 60px"}}>
        <PlatformSection
          title="YouTube"
          icon="📺"
          color="#ff6b6b"
          bgColor="rgba(255,107,107,0.06)"
          borderColor="rgba(255,107,107,0.2)"
          desc={apiKey?"海量日语学习内容，需要 VPN 访问":"需要设置 API Key 后使用"}
          videos={ytVideos}
          onSelectVideo={onSelectVideo}
          onSearch={apiKey?onSearchYt:onSettings}
          ctaLabel={apiKey?"搜索 YouTube":"先设置 API Key"}
          ctaBadge={!apiKey&&<span style={{background:"rgba(255,107,107,0.15)",color:"#ff6b6b",fontSize:10,padding:"2px 8px",borderRadius:4}}>需 VPN + API Key</span>}
        />
        <PlatformSection
          title="哔哩哔哩 B站"
          icon="🈴"
          color="#00a1d6"
          bgColor="rgba(0,161,214,0.06)"
          borderColor="rgba(0,161,214,0.2)"
          desc="B站日语学习内容，中国大陆直接访问，无需 VPN 或 API Key"
          videos={biliVideos}
          onSelectVideo={onSelectVideo}
          onSearch={onSearchBili}
          ctaLabel="搜索 B站视频"
          ctaBadge={<span style={{background:"rgba(0,161,214,0.15)",color:"#00a1d6",fontSize:10,padding:"2px 8px",borderRadius:4}}>✅ 无需VPN</span>}
        />
      </div>
    </div>
  );
}

// ─── App Root ─────────────────────────────────────────────────────────────────
export default function App(){
  const [page,setPage]=useState("home");
  const [currentVideo,setCurrentVideo]=useState(null);
  const [showReview,     setShowReview]     = useState(false);
  const [showYtSearch,   setShowYtSearch]   = useState(false);
  const [showBiliImport, setShowBiliImport] = useState(false);
  const [showSettings,   setShowSettings]   = useState(false);

  const [apiKey, setApiKey] = useState(() => { try { return localStorage.getItem("sjp_apikey")||""; } catch{return "";} });
  const [videos, setVideos] = useState(() => { try { const v=localStorage.getItem("sjp_videos"); return v?JSON.parse(v):DEMO_VIDEOS; } catch{return DEMO_VIDEOS;} });
  const [saved,  setSaved]  = useState(() => { try { const s=localStorage.getItem("sjp_saved");  return s?JSON.parse(s):[]; } catch{return [];} });

  useEffect(()=>{ try{localStorage.setItem("sjp_apikey",apiKey);}catch{} },[apiKey]);
  useEffect(()=>{ try{localStorage.setItem("sjp_videos",JSON.stringify(videos));}catch{} },[videos]);
  useEffect(()=>{ try{localStorage.setItem("sjp_saved", JSON.stringify(saved)); }catch{} },[saved]);

  function handleSave(item){setSaved(prev=>prev.find(s=>s.text===item.text)?prev:[...prev,item]);}
  function handleImported(vid){setVideos(prev=>prev.find(v=>v.id===vid.id)?prev.map(v=>v.id===vid.id?vid:v):[...prev,vid]);}

  return(
    <>
      {showReview     && <ReviewPanel saved={saved} onClose={()=>setShowReview(false)}/>}
      {showSettings   && <SettingsModal apiKey={apiKey} onSave={setApiKey} onClose={()=>setShowSettings(false)}/>}
      {showYtSearch   && <SearchModal platform="youtube" apiKey={apiKey} onImported={handleImported} onClose={()=>setShowYtSearch(false)}/>}
      {showBiliImport && <BiliImportModal onImported={handleImported} onClose={()=>setShowBiliImport(false)}/>}

      {page==="home"&&(
        <HomePage videos={videos} saved={saved} apiKey={apiKey}
          onSelectVideo={v=>{setCurrentVideo(v);setPage("player");}}
          onReview={()=>setShowReview(true)}
          onSearchYt={()=>setShowYtSearch(true)}
          onSearchBili={()=>setShowBiliImport(true)}
          onSettings={()=>setShowSettings(true)}/>
      )}
      {page==="player"&&currentVideo&&(
        <VideoPage video={currentVideo} saved={saved} onSave={handleSave} onBack={()=>setPage("home")}/>
      )}
    </>
  );
}
