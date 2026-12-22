// Seats that play a sample clip while their assistant works: id → {slot, src, activity}.
// The local preview fills this in (public/js/air-studio-entry.js). A deployed room has no sample seats.
export const samples={};
export const cushionTop=.61, chairOffset=-.94;
export function movement(elapsed){
  if(elapsed<1.8){
    const t=Math.max(0,elapsed/1.8), eased=t*t*(3-2*t);
    return {phase:"이동",dx:1.46*(1-eased),dz:-.28*(1-eased),y:.035+.075*Math.abs(Math.sin(t*Math.PI*5)),size:1.78};
  }
  if(elapsed<2.55){
    const t=(elapsed-1.8)/.75;
    return {phase:"착석",dx:0,dz:0,y:.035+(cushionTop-.035)*t,size:1.78-.57*t};
  }
  return {phase:"작업",dx:0,dz:0,y:cushionTop,size:1.21};
}
export function seatClips(gl){
  const clips=new Map();
  function load(id,url){
    const old=clips.get(id);
    if(old){old.video.pause();old.video.removeAttribute("src");old.video.load();gl.deleteTexture(old.texture);}
    const video=document.createElement("video");video.loop=true;video.muted=true;video.playsInline=true;video.preload="auto";
    const clip={video,texture:gl.createTexture(),last:-1,failed:false};
    gl.bindTexture(gl.TEXTURE_2D,clip.texture);
    for(const p of [gl.TEXTURE_MAG_FILTER,gl.TEXTURE_MIN_FILTER])gl.texParameteri(gl.TEXTURE_2D,p,gl.LINEAR);
    for(const p of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,p,gl.CLAMP_TO_EDGE);
    video.onerror=()=>{clip.failed=true;};video.src=url;video.load();
    clips.set(id,clip);return clip;
  }
  return {get(id,override){if(!samples[id])return null;const url=override||new URL("./clips/"+samples[id].src,import.meta.url).href;
    const old=clips.get(id);return old?.video.src===url?old:load(id,url);},
    pauseExcept(ids){for(const [id,c] of clips)if(!ids.has(id)&&!c.video.paused)c.video.pause();},
    dispose(){for(const c of clips.values()){c.video.pause();c.video.removeAttribute("src");c.video.load();gl.deleteTexture(c.texture);}clips.clear();}
  };
}
