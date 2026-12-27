import { stageMark } from "./office-feed.js";
import {samples, movement, seatClips, chairOffset, cushionTop} from './seated-media.js';
import { buildOffice } from './model.js';
import { boardChairs, seats, portraitFor, zones } from './layout.js';

export const vert = `#version 300 es
layout(location=0) in vec3 pos;
layout(location=1) in vec3 normal;
layout(location=2) in vec3 tint;
layout(location=3) in float material;
uniform mat4 camera, sun;
out vec3 P,N,C,L;flat out int M;
void main(){P=pos;N=normal;C=tint;M=int(material);L=(sun*vec4(pos,1.)).xyz*.5+.5;gl_Position=camera*vec4(pos,1.);}`;
export const roomFragment = (shadowRadius = 2, heightSamples = 12) => `#version 300 es
precision highp float;
in vec3 P,N,C,L;flat in int M;
uniform sampler2D shadows,heights;
uniform vec4 clipArea;uniform vec3 roomLight;uniform float blocks;
out vec4 color;
float hash(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
float noise(vec2 p){vec2 k=floor(p),r=fract(p);r=r*r*(3.-2.*r);return mix(mix(hash(k),hash(k+vec2(1,0)),r.x),mix(hash(k+vec2(0,1)),hash(k+1.),r.x),r.y);}
void main(){
 bool floorTop=abs(P.y-.025)<.001 && (M==1||M==4) && abs(N.y)>.99;
 if(!floorTop && (P.x<clipArea.x||P.z<clipArea.y||P.x>clipArea.z||P.z>clipArea.w))discard;
 vec3 n=normalize(N),base=C;vec2 q=abs(n.y)>.65?P.xz:vec2(abs(n.z)>.5?P.x:P.z,P.y);
 if(M==1){
  if(P.y<.04){q=mat2(.707,-.707,.707,.707)*q;vec2 blocks=floor(q/1.5);if(mod(blocks.x+blocks.y,2.)>.5)q=q.yx;}
  float row=floor(q.y*2.15);float t=q.x*.30+hash(vec2(row,1.))*5.;
  float seam=min(min(fract(q.y*2.15),1.-fract(q.y*2.15))/2.15,min(fract(t),1.-fract(t))/.29);
  float join=smoothstep(.0,.018,seam);float grain=noise(vec2(q.x*.88,q.y*26.));
  base*=.84+.085*grain+.085*hash(vec2(row,floor(t)));
  base*=mix(.82,1.,join);
 }
 if(M==2)base*=.89+.10*noise(q*55.)+.035*sin(q.x*96.)*sin(q.y*89.);
 if(M==4){base*=.93+.065*noise(q*12.);vec2 tile=fract(q*.85);base*=mix(.76,1.,smoothstep(.0,.024,min(min(tile.x,tile.y),min(1.-tile.x,1.-tile.y))));}
 if(M==6){vec2 pane=vec2(P.x,P.y);float tower=.86+hash(vec2(floor(pane.x*3.),8.))*.76;
 base=mix(vec3(.27,.49,.55),vec3(.88,.66,.43),smoothstep(.8,2.,pane.y));
 if(pane.y<tower){base=vec3(.19,.33,.37); if(fract(pane.x*17.)>.67&&fract(pane.y*17.)>.53)base+=vec3(.39,.27,.12);}
 }
 float shadow=0.;float bias=max(.00060,.0018*(1.-dot(n,normalize(vec3(-.51,.84,-.27)))));
 for(int i=-${shadowRadius};i<=${shadowRadius};i++)for(int j=-${shadowRadius};j<=${shadowRadius};j++){float d=texture(shadows,L.xy+vec2(i,j)*.00125).r;shadow+=L.z-bias>d?1./${(shadowRadius*2+1)**2}.:0.;}
 float lam=max(dot(n,normalize(vec3(-.51,.84,-.27))),0.);
 vec3 light=vec3(.52,.57,.63)+(.13+.61*lam)*(1.-.63*shadow)*vec3(1.08,.98,.82);
 float warm=exp(-.021*dot(P.xz-vec2(8.,5.),P.xz-vec2(8.,5.)));
 light+=vec3(.11,.055,.010)*warm;
 if(M==3)light+=.17*pow(max(0.,dot(n,normalize(vec3(-.20,.92,.26)))),10.);
 if(M>=5)light=mix(light,vec3(1.12,1.11,1.03),.78);
 if(P.y<.14){
  float wall=min(min(13.-abs(P.x),8.52-abs(P.z)),abs(P.z-3.35));
  light*=.73+.27*smoothstep(.02,1.,wall);

 }
 // Top-down depth gives the stationary furniture soft contact occlusion on nearby surfaces.
 vec2 ht=vec2(.5+P.x/28.,.5-P.z/18.);float occlusion=0.;
 for(int k=0;k<${heightSamples};k++){
  float a=float(k)*2.39996,r=.16+float(k%4)*.26;
  vec2 sampleUV=ht+vec2(cos(a)/28.,sin(a)/18.)*r;
  float dy=(.5-texture(heights,sampleUV).r)*72.-P.y;
  occlusion+=smoothstep(.04,r+.20,dy)*(1.-.45*smoothstep(1.,4.,dy))/${heightSamples}.;
 }
 light*=1.-.43*occlusion;
 float edge=min(13.-abs(P.x),8.55-abs(P.z));
 light*=.78+.22*smoothstep(-.1,2.2,edge);
 float pool=exp(-.24*pow(8.15+P.z,2.))*(.4+.6*pow(.5+.5*cos(P.x*1.56),2.));
 light+=pool*vec3(.27,.15,.044);
 vec3 shaded=clamp(base*light*.93*roomLight,0.,1.);if(blocks>.5)shaded=floor(shaded*12.+.5)/12.;color=vec4(shaded,1.);
}`;
export const depthVert = `#version 300 es
layout(location=0) in vec3 pos;uniform mat4 sun;out vec3 P;
void main(){P=pos;gl_Position=sun*vec4(pos,1.);}`;
export const depthFrag = '#version 300 es\nprecision highp float;in vec3 P;uniform vec4 clipArea;void main(){if(P.y>.03 && (P.x<clipArea.x||P.z<clipArea.y||P.x>clipArea.z||P.z>clipArea.w))discard;}';
export const spriteVert = `#version 300 es
layout(location=0) in vec2 corner;uniform mat4 camera;
uniform vec3 center,rightAxis,upAxis;uniform vec2 tile;uniform float size;
out vec2 uv;out vec2 portrait;
void main(){portrait=vec2(corner.x+.5,1.-corner.y);vec3 p=center+(rightAxis*corner.x+upAxis*corner.y)*size;gl_Position=camera*vec4(p,1.);
 // Unfold the seated portrait towards the eye so the top of the billboard clears the desk.

 uv=(tile+vec2(corner.x+.5,1.-corner.y))/vec2(4.,3.);}`;
export const spriteFrag = `#version 300 es
precision mediump float;uniform sampler2D atlas;uniform float enabled,identity,videoFrame;in vec2 uv,portrait;out vec4 color;
float oval(vec2 p,vec2 center,vec2 radius){return 1.-smoothstep(.95,1.03,length((p-center)/radius));}
void coat(inout vec4 art,vec3 rgb,float mask){art=mix(art,vec4(rgb,1.),mask);}
vec4 original(vec2 p,float id){
 vec4 art=vec4(0);vec3 ink=vec3(.12,.15,.19),cream=vec3(.99,.90,.68);
 bool sun=id<3.5,owl=id>3.5&&id<4.5;
 vec3 cap=sun?vec3(.99,.66,.14):owl?vec3(.20,.43,.66):vec3(.36,.64,.30);
 vec3 coatColor=sun?vec3(.85,.32,.26):owl?vec3(.16,.24,.38):vec3(.64,.78,.36);
 coat(art,ink,oval(p,vec2(.50,.76),vec2(.30,.23)));coat(art,coatColor,oval(p,vec2(.50,.76),vec2(.28,.21)));
 if(sun){
   for(int i=0;i<9;i++){float a=float(i)*.698;coat(art,cap,oval(p,vec2(.50,.41)+vec2(cos(a),sin(a))*.28,vec2(.12)));}
 }else if(owl){
   coat(art,ink,oval(p,vec2(.27,.26),vec2(.13,.21)));coat(art,ink,oval(p,vec2(.73,.26),vec2(.13,.21)));
 }else{
   coat(art,vec3(.12,.41,.22),oval(p,vec2(.39,.21),vec2(.19,.085)));
   coat(art,vec3(.52,.76,.30),oval(p,vec2(.59,.14),vec2(.12,.13)));
 }
 coat(art,ink,oval(p,vec2(.5,.46),vec2(.33,.28)));coat(art,cap,oval(p,vec2(.5,.46),vec2(.31,.26)));
 for(int i=0;i<2;i++){float x=.375+.25*float(i);coat(art,cream,oval(p,vec2(x,.46),vec2(owl?.123:.082,owl?.125:.088)));coat(art,ink,oval(p,vec2(x,.47),vec2(.038,.056)));}
 coat(art,owl?vec3(.95,.60,.16):ink,oval(p,vec2(.5,.57),vec2(.042,.026)));
 if(sun){coat(art,cream,oval(p,vec2(.68,.77),vec2(.11)));coat(art,cap,oval(p,vec2(.68,.77),vec2(.065)));}
 if(owl){coat(art,cream,oval(p,vec2(.64,.77),vec2(.12)));coat(art,vec3(.78,.28,.25),clamp(1.-abs((p.x-.64)+(p.y-.77)*.42)/.024,0.,1.)*oval(p,vec2(.64,.77),vec2(.07,.105)));}
 return art;
}
void main(){if(videoFrame<-.5){float falloff=1.-smoothstep(.12,.49,length((portrait-.5)*vec2(1.,1.45)));if(falloff<.005)discard;color=vec4(.13,.066,.028,falloff*.37);return;}vec4 art=videoFrame>.5?texture(atlas,portrait):identity>=3.?original(portrait,identity):texture(atlas,uv);if(art.a<.27) discard;
float grey=dot(art.rgb,vec3(.30,.59,.11));color=vec4(mix(vec3(grey)*.73,art.rgb,.27+.73*enabled),art.a);}`;

export function cameraMatrix(x, y, z, az, el, hx, hy) {
  const a = az * Math.PI / 180,
    e = el * Math.PI / 180,
    sa = Math.sin(a),
    ca = Math.cos(a),
    se = Math.sin(e),
    ce = Math.cos(e);
  const right = [ca, 0, -sa],
    up = [-sa * se, ce, -ca * se],
    near = [sa * ce, se, ca * ce],
    target = [x, y, z];
  const dot = (v) => v.reduce((n, k, i) => n + k * target[i], 0);
  const m = new Float32Array(16);
  for (let i = 0; i < 3; i++) {
    m[4 * i] = right[i] / hx;
    m[4 * i + 1] = up[i] / hy;
    m[4 * i + 2] = -near[i] / 36;
  }
  m[12] = -dot(right) / hx;
  m[13] = -dot(up) / hy;
  m[14] = dot(near) / 36;
  m[15] = 1;
  return { m, right, up };
}
export function link(gl, v, f) {
  const p = gl.createProgram();
  for (const [kind, source] of [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]]) {
    const s = gl.createShader(kind);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
    gl.attachShader(p, s);
    gl.deleteShader(s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
  const u = {};
  for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
    const k = gl.getActiveUniform(p, i).name;
    u[k] = gl.getUniformLocation(p, k);
  }
  return { p, u };
}
export async function createStudio(canvas, overlay, activate, scene = {}) {
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, depth: true });
  if (!gl) throw Error('WebGL 2를 사용할 수 없습니다.');
  const art = new Image();
  art.src = new URL('./portraits-3cd12cae.webp', import.meta.url).href;
  await art.decode();
  let count, seated, data;
  function build() {
    const room = buildOffice(scene);
    count = room.length / 10;
    seated = Object.values(samples).map(({slot}) => ({slot, mesh:buildOffice(scene,slot)}));
    data = new Float32Array(room.length + seated.reduce((n,part)=>n+part.mesh.length,0));
    data.set(room);
    let offset = room.length;
    for (const part of seated) {
      part.first = offset / 10;
      data.set(part.mesh,offset);
      offset += part.mesh.length;
    }
  }
  build();
  const sun = cameraMatrix(0, 0, 0, -118, 55, 18, 17).m;
  const media=seatClips(gl);
  let gpu, current, frame = 0, timer=0, started=performance.now(), run=-1, overlays="", inView=true;
  function initialize() {
    const mesh = link(gl, vert, roomFragment()),
      depth = link(gl, depthVert, depthFrag),
      actor = link(gl, spriteVert, spriteFrag);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    let buffer = gl.createBuffer();
    const shapes = buffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    [3, 3, 3, 1].forEach((size, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, gl.FLOAT, false, 40, i * 12);
    });
    const billboard = gl.createVertexArray();
    gl.bindVertexArray(billboard);
    buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-.5, 0, .5, 0, .5, 1, -.5, 0, .5, 1, -.5, 1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const shadow = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, shadow);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.DEPTH_COMPONENT24,
      2048,
      2048,
      0,
      gl.DEPTH_COMPONENT,
      gl.UNSIGNED_INT,
      null,
    );
    function params(filter) {
      for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) {
        gl.texParameteri(gl.TEXTURE_2D, k, filter);
      }
      for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) {
        gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
      }
    }
    params(gl.NEAREST);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shadow, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw Error('그림자 버퍼 초기화 실패');
    }
    gl.enable(gl.DEPTH_TEST);
    const heights = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, heights);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.DEPTH_COMPONENT24,
      1024,
      1024,
      0,
      gl.DEPTH_COMPONENT,
      gl.UNSIGNED_INT,
      null,
    );
    params(gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    let lastBounds = '';
    function lighting(bounds) {
      const key = bounds.join(',');
      if (key === lastBounds) return;
      lastBounds = key;
      gl.useProgram(depth.p);
      gl.bindVertexArray(vao);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.uniform4fv(depth.u.clipArea,bounds);
      for(const [texture,size,matrix] of [[shadow,2048,sun],[heights,1024,cameraMatrix(0,0,0,0,90,14,9).m]]) {
        gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.TEXTURE_2D,texture,0);
        gl.viewport(0,0,size,size);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.uniformMatrix4fv(depth.u.sun,false,matrix);
        gl.drawArrays(gl.TRIANGLES,0,count);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    }
    const atlas = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, atlas);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, art);
    params(gl.LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    function reload() {
      gl.bindBuffer(gl.ARRAY_BUFFER, shapes);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      lastBounds = '';
    }
    return { mesh, actor, vao, billboard, atlas, shadow, heights, lighting, reload };
  }
  gpu = initialize();
  function draw() {
    if (!current || !canvas.clientHeight || gl.isContextLost()) return;
    const { people, view, page, zoom, selected, speakers, angle } = current;
    const w = canvas.clientWidth, h = canvas.clientHeight, dpr = Math.min(devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const mobile = matchMedia('(max-width:760px)').matches;
    const meeting = view === 'meeting', area = zones.find((z) => z.id === view);
    const subset = people.filter((p) => Math.floor(p.slot / 20) === page);
    const focused = people.find((p) => p.id === selected) || subset[0];
    const chosen = seats[(focused?.slot || 0) % 20];
    let bounds = area ? area.bounds : [-13.6, -8.85, 13.6, 8.85];
    if (meeting) bounds = [-4.30, -6.60, .10, 2.61];
    if (zoom && view === 'map') {
      if(samples[focused?.id]){
        const dual=!angle && !mobile && w/h>1.5;
        bounds=[chosen.x-(dual?2.1:1.58),chosen.z-1.62,chosen.x+(dual&&focused.slot===12?5.55:1.68),chosen.z+.89];
      }else bounds=[chosen.x-1.75,chosen.z-1.62,chosen.x+1.75,chosen.z+1.0];
    }
    let [left, back, right, front] = bounds;
    const portrait = current.vertical && h > w;
    const az = meeting ? (angle ? 70 : 88) : (portrait ? (angle ? 72 : 90) : (angle ? (zoom ? 79 : 29) : zoom ? -27 : -13)),
      elev = meeting ? 46 : (zoom?27:(mobile ? 39 : 43)),
      sin = Math.sin(elev * Math.PI / 180),
      cos = Math.cos(elev * Math.PI / 180);
    const rad = Math.abs(az) * Math.PI / 180, dx = (right - left) / 2, dz = (front - back) / 2;
    const fit = Math.max(
      (dx * Math.cos(rad) + dz * Math.sin(rad) + .18) / (w / h),
      (dz * Math.cos(rad) + dx * Math.sin(rad)) * sin + 1.15 * cos + .16,
    );
    const { m, ...rest } = cameraMatrix(
      (left + right) / 2,
      .60,
      (back + front) / 2,
      az,
      elev,
      fit * w / h,
      fit,
    );
    function project(x, y, z) {
      return [
        (m[0] * x + m[4] * y + m[8] * z + m[12] + 1) * w / 2,
        (1 - m[1] * x - m[5] * y - m[9] * z - m[13]) * h / 2,
      ];
    }
    const clipArea = area || zoom ? bounds.map((v,i) => v + (i<2 ? -.12 : .12)) : [-20,-20,20,20];
    gpu.lighting(clipArea);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const { mesh, actor, vao, billboard, atlas, shadow } = gpu;
    gl.useProgram(mesh.p);
    gl.uniform3fv(mesh.u.roomLight,scene.light || [1,1,1]);
    gl.uniform1f(mesh.u.blocks,scene.props === "blocks" ? 1 : 0);
    gl.bindVertexArray(vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, shadow);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, gpu.heights);
    gl.uniform1i(mesh.u.heights, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform4fv(mesh.u.clipArea,clipArea);
    gl.uniform1i(mesh.u.shadows, 0);
    gl.uniformMatrix4fv(mesh.u.sun, false, sun);
    gl.uniformMatrix4fv(mesh.u.camera, false, m);
    gl.drawArrays(gl.TRIANGLES, 0, count);
    if(current.run!==run){run=current.run;started=performance.now();}
    const elapsed=(performance.now()-started)/1000;
    const actorTime=id=>{
      const a=current.activity(id);
      if(a.state==="working")return Math.max(0,(Date.now()-a.started)/1000);
      return run>0?elapsed:Infinity;
    };
    if(!meeting) {
      for(const part of seated) {
        if(subset.some(user => user.on && samples[user.id]?.slot === part.slot && user.slot === part.slot && actorTime(user.id)>=2.55))
          gl.drawArrays(gl.TRIANGLES,part.first,part.mesh.length/10);
      }
    }
    gl.useProgram(actor.p);
    gl.bindVertexArray(billboard);
    gl.bindTexture(gl.TEXTURE_2D, atlas);
    gl.uniform1i(actor.u.atlas, 0);
    gl.uniformMatrix4fv(actor.u.camera, false, m);
    gl.uniform3fv(actor.u.rightAxis, rest.right);
    gl.uniform3fv(actor.u.upAxis, [0,1,0]);
    gl.uniform1f(actor.u.videoFrame,0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    if ((!area || view === 'command') && !zoom) {
      gl.uniform1f(actor.u.identity,0);gl.uniform2f(actor.u.tile,2,2); // Official mascot, independent of participant counts.
      gl.uniform3f(actor.u.center,-8.1,.95,6.05);gl.uniform1f(actor.u.size,1.85);
      gl.uniform1f(actor.u.enabled,1);gl.drawArrays(gl.TRIANGLES,0,6);
    }
    const pins = [], active=new Set(), poses={};
    let needsFrame=false;
    subset.forEach((user, j) => {
      let seat = seats[user.slot % 20], x = seat.x, z = seat.z + chairOffset;
      if (meeting && j < 10) {
        seat = boardChairs[j];
        x = seat.x;
        z = seat.z + .08;
      }
      if ((area || zoom) && (x < left || x > right || z < back || z > front)) return;
      const { tile, identity } = portraitFor(user);
      const spec=samples[user.id], animated=spec && !meeting && user.on;
      const event=current.activity(user.id);
      const pose=animated?movement(actorTime(user.id)):{phase:"정지",dx:0,dz:0,y:cushionTop,size:1.21};
      x+=pose.dx;z+=pose.dz;
      const clip=animated && (event.state==="working"||current.run>0) && pose.phase==="작업"?media.get(user.id,current.overrides[user.id]):null;
      let movingPicture=false;
      gl.bindTexture(gl.TEXTURE_2D,atlas);
      if(clip && !clip.failed){
        const video=clip.video;
        active.add(user.id);
        if(video.paused && !clip.starting){clip.starting=true;video.play().catch(()=>{clip.failed=true;}).finally(()=>{clip.starting=false;});}
        if(video.readyState>=2){
          gl.bindTexture(gl.TEXTURE_2D,clip.texture);
          if(video.currentTime!==clip.last){
            gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,video);clip.last=video.currentTime;
          }
          movingPicture=true;
        }
      }
      if(animated){
        poses[user.id]={activity:event.label,job:event.job,slot:user.slot,phase:pose.phase,custom:!!current.overrides[user.id],source:movingPicture?"영상":clip?.failed?"원본 초상":"초상",x,y:pose.y,z,
          frame:clip?.video.currentTime||0,decoded:clip?.video.getVideoPlaybackQuality?.().totalVideoFrames||0};
        needsFrame ||= pose.phase!=="작업" || Boolean(clip&&!clip.failed);
      }
      const shadowSize=pose.phase==="이동" ? .96:.77;
      gl.uniform1f(actor.u.videoFrame,-1);
      gl.uniform3fv(actor.u.rightAxis,[1,0,0]);gl.uniform3fv(actor.u.upAxis,[0,0,1]);
      gl.uniform3f(actor.u.center,x+.045,pose.phase==="이동"?.033:cushionTop+.004,z-shadowSize*.5);
      gl.uniform1f(actor.u.size,shadowSize);gl.depthMask(false);gl.drawArrays(gl.TRIANGLES,0,6);gl.depthMask(true);
      gl.uniform3fv(actor.u.rightAxis,rest.right);gl.uniform3fv(actor.u.upAxis,[0,1,0]);
      gl.uniform1f(actor.u.videoFrame,Number(movingPicture));
      gl.uniform1f(actor.u.identity,identity);
      gl.uniform2f(actor.u.tile, tile % 4, Math.floor(tile / 4));
      gl.uniform3f(actor.u.center, x, pose.y, z);
      gl.uniform1f(actor.u.size, pose.size);
      gl.uniform1f(actor.u.enabled, Number(user.on));
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      const [px, py] = project(x, pose.y+.06,z);
      if (px > 12 && px < w - 12 && py > 9 && py < h - 10) {
        pins.push({ user, px, py, face: project(x, 1.16, z + .24) });
      }
    });
    gl.disable(gl.BLEND);
    media.pauseExcept(active);
    canvas.dataset.poses=JSON.stringify(poses);
    if(current.motionInfo){
      const p=poses[current.selected];
      current.motionInfo.textContent=(p&&(p.activity==="답변 중"||run>0)?((p.custom?"교체 영상":samples[current.selected].activity+" 샘플")+" · "+p.phase+(p.source==="원본 초상"?" · 영상 대체":"")+"  |  "):"")+"방 활동 · "+current.activity(current.selected).label;
    }
    clearTimeout(timer);
    if(needsFrame && inView && !document.hidden)timer=setTimeout(draw,83);
    const stageFor=id=>stageMark(current.activity(id).state);
    const overlayKey=JSON.stringify([w,h,zoom,view,selected,angle,page,current.vertical,people,people.map(p=>stageFor(p.id)),speakers,Object.values(poses).map(p=>[p.phase,Math.round(p.x*5),Math.round(p.y*5)]),elapsed<2.55?Math.floor(elapsed*6):"seated"]);
    if(overlays===overlayKey)return;
    overlays=overlayKey;
    overlay.replaceChildren();
    const used = [];
    function place(text, x, y, cls, onClick, width, priority = false) {
      const button = document.createElement(onClick ? 'button' : 'span');
      button.className = cls;
      button.textContent = text;
      if (onClick) button.onclick = onClick;
      button.style.left = x + 'px';
      button.style.top = y + 'px';
      overlay.append(button);
      const bw = button.offsetWidth || width, bh = button.offsetHeight || 16;
      const bx = Math.max(1, Math.min(w - bw - 1, x - bw / 2)), by = y;
      const box = [bx, by, bx + bw, by + bh];
      const touch = (b) => bx < b[2] + 2 && bx + bw > b[0] - 2 && by < b[3] + 1 && by + bh > b[1] - 1;
      const headSize = 1.39 * h / (2 * fit);
      const faces = cls === 'speech'
        ? pins.map((p) => [p.px - headSize * .53, p.py - headSize - 5, p.px + headSize * .53, p.py - 4])
        : [];
      if (by < 0 || by + bh > h || (!priority && used.some(touch)) || faces.some(touch)) {
        button.remove();
        return null;
      }
      used.push(box);
      button.style.left = bx + 'px';
      return button;
    }
    for (const { user, px, py } of pins) {
      const recent = speakers.some((s) => s.person === user.id);
      if (mobile && !zoom && !meeting && !recent && user.id !== selected) continue;
      const b = place(
        user.name,
        px,
        py,
        'pin' + (user.on ? ' online' : '') + (user.id === selected ? ' active' : ''),
        () => activate('person', user.id),
        48,
      );
      if (b) {
        b.dataset.id = user.id;
        b.dataset.stage = stageFor(user.id);
        b.title = user.name + (user.on ? ' · ON' : ' · OFF');
      }
    }
    for (const s of speakers.slice(0, mobile ? 1 : 2)) {
      const a = pins.find((p) => p.user.id === s.person);
      if (!a) continue;
      let bubble;
      for (
        const [dx, dy] of [
          [0, -h / fit * .76 - 24],
          [0, 2 - a.py],
          [-62, -27],
          [62, -27],
          [0, 19],
          [-48, 19],
          [48, 19],
          [-w * .34, 2 - a.py],
          [w * .26, 2 - a.py],
          [-w * .36, 8],
        ]
      ) {
        const caption = s.text.slice(0, mobile ? 10 : 18);
        const detached = Math.abs(dx) > 30 || Math.abs(dy) > h / fit + 18;
        bubble = place(
          detached ? a.user.name + ' · ' + caption : caption,
          a.px + dx,
          a.py + dy,
          'speech',
          null,
          110,
        );
        if (bubble) break;
      }
      if (!bubble && mobile) {
        for (const [x, y] of [[0, 2], [0, h - 23], [w, h - 23]]) {
          bubble = place(
            a.user.name + ' · ' + (s.text.length > 8 ? s.text.slice(0, 7).trimEnd() + '…' : s.text),
            x,
            y,
            'speech',
            null,
            96,
          );
          if (bubble) break;
        }
      }
    }
    if (view === 'map' && !zoom) {
      for (const [id, x, z] of [['meeting', -2.06, 2.95], ['command', -7.8, 8.0], ['cafe', 7.4, 8.0]]) {
        const [px, py] = project(x, .16, z);
        const zone = zones.find((a) => a.id === id);
        place(zone.name, px, py - 9, 'zone-sign', () => activate('zone', id), 58);
      }
    }
    canvas.onclick = (event) => {
      const r = canvas.getBoundingClientRect(),
        u = (event.clientX - r.left) * 2 / w - 1 - m[12],
        v = 1 - (event.clientY - r.top) * 2 / h - m[13];
      const det = m[0] * m[9] - m[8] * m[1],
        wx = (u * m[9] - v * m[8]) / det,
        wz = (v * m[0] - u * m[1]) / det;
      const near = pins.find((a) =>
        Math.abs(a.px - event.clientX + r.left) < Math.max(8, w / 70) &&
        Math.abs(a.py - event.clientY + r.top - 11) < 18
      );
      if (near) {
        activate('person', near.user.id);
        return;
      }
      const zone = zones.find(({ bounds: [l, b, r, f] }) => wx >= l && wx <= r && wz >= b && wz <= f);
      if (zone) activate('zone', zone.id);
    };
  }
  function render(state) {
    current = state;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      draw();
      if (canvas.clientHeight && !performance.getEntriesByName('atelier-visible').length) {
        requestAnimationFrame(() => performance.mark('atelier-visible'));
      }
    });
  }
  const resize = new ResizeObserver(() => current && render(current));
  resize.observe(canvas);
  const visibility=()=>{clearTimeout(timer);if(document.hidden||!inView)media.pauseExcept(new Set());else if(current)render(current);};
  const seen=new IntersectionObserver(([entry])=>{inView=entry.isIntersecting;visibility();});
  seen.observe(canvas);document.addEventListener("visibilitychange",visibility);
  return {
    render,
    /** 같은 캔버스에서 색, 조명, 소품만 바꿔 다시 그린다(꾸미기 미리보기). */
    setScene(next) {
      scene = next;
      build();
      gpu.reload();
      if (current) render(current);
    },
    dispose() {
      current = null;
      resize.disconnect(); seen.disconnect();document.removeEventListener("visibilitychange",visibility);clearTimeout(timer);media.dispose();
      cancelAnimationFrame(frame);
      canvas.onclick = null;
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}
