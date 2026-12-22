// 전체 화면 3D 오피스의 인물: 2D 좌석 지도와 같은 8방향 시트를 세워 그린다.
// 구름 가족 시트(512×320, 칸 64px)와 초대장 캐릭터 시트(1536×960, 칸 192px)는 배치가 같다:
// 열 = 방향 8개(sprites-gait 의 directions 순서), 행 0–3 = 걷기, 행 4 = 서 있기. 발 아래 바닥점은 칸 높이의 56/64.
import { facing, sheetAsset, sheetFor } from "./sprites-gait-cb69c4b5.js?v=3";
import { link } from "./studio.js";

const vertex = `#version 300 es
layout(location=0) in vec2 point;
uniform mat4 camera;
uniform vec3 center, right;
uniform vec2 cell;
uniform float size, pixels;
out vec2 uv;
void main() {
  vec2 inside = (vec2(point.x+.5, 1.-point.y)*(pixels-1.)+.5)/pixels;
  uv = (cell+inside)/vec2(8.,5.);
  gl_Position = camera*vec4(center + size*(right*point.x+vec3(0.,point.y-.125,0.)),1.);
}`;
const fragment = `#version 300 es
precision mediump float;
uniform sampler2D art;
uniform float dim;
in vec2 uv;
out vec4 color;
void main() {
  color=texture(art,uv); if(color.a<.04)discard;
  float grey=dot(color.rgb,vec3(.3,.59,.11));
  color.rgb=mix(color.rgb,vec3(grey)*.9+.04,dim);
}`;

// 한 걸음 주기(방 단위). 초대장 캐릭터의 보폭(mascotWalkRow)과 같은 값이다.
const cycle = .78;
export const spriteHeight = 1.7, spriteTop = 1.32;
export { sheetFor };

export function actorSprites(gl, quad) {
  const { p, u } = link(gl, vertex, fragment), atlases = new Map(), memory = new Map();
  let alive = true;
  function atlas(id, illustrated) {
    const key = (illustrated ? "i:" : "p:") + id;
    let made = atlases.get(key);
    if (made) return made;
    made = { texture: gl.createTexture(), ready: false, failed: false, pixels: illustrated ? 192 : 64 };
    atlases.set(key, made);
    const image = new Image(), [wide, high] = illustrated ? [1536, 960] : [512, 320];
    image.onload = () => {
      if (!alive || image.naturalWidth !== wide || image.naturalHeight !== high) return;
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, made.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      const filter = illustrated ? gl.LINEAR : gl.NEAREST;
      for (const k of [gl.TEXTURE_MAG_FILTER, gl.TEXTURE_MIN_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, filter);
      for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
      made.ready = true;
    };
    // 시트를 받지 못하면 그 인물은 기본 구름송이로 대신 그린다(안 보이게 두지 않는다).
    image.onerror = () => { made.failed = true; };
    image.src = illustrated ? sheetAsset(id) : "/space/sprites/" + id + ".png";
    return made;
  }
  return {
    // 처음 그릴 때 필요한 시트를 미리 받는다.
    warm(sheets) { for (const sheet of sheets) atlas(sheet.id, sheet.illustrated); },
    // list: { key, sheet:{id,illustrated}, x, y, z, heading:[dx,dz], walking, row?, dim, scale, deep }
    // deep 이 큰(먼) 것부터 그려 가까운 인물이 위에 온다. 방 가구와는 깊이 검사로 가린다.
    paint(list, camera, yaw) {
      const c = Math.cos(yaw), s = Math.sin(yaw), seen = new Set();
      gl.useProgram(p); gl.bindVertexArray(quad.vao);
      gl.uniformMatrix4fv(u.camera, false, camera); gl.uniform3f(u.right, c, 0, -s); gl.uniform1i(u.art, 2);
      gl.activeTexture(gl.TEXTURE2);
      for (const item of [...list].sort((a, b) => b.deep - a.deep)) {
        seen.add(item.key);
        let sheet = atlas(item.sheet.id, item.sheet.illustrated), size = spriteHeight * (item.scale || 1);
        if (sheet.failed && !(item.sheet.id === "gureumsongi" && !item.sheet.illustrated)) {
          sheet = atlas("gureumsongi", false);
          if (item.sheet.illustrated) size *= 1.22;
        }
        let kept = memory.get(item.key);
        if (!kept) memory.set(item.key, kept = { x: item.x, z: item.z, travelled: 0, column: null });
        const moved = Math.hypot(item.x - kept.x, item.z - kept.z);
        kept.x = item.x; kept.z = item.z;
        kept.travelled = item.walking ? kept.travelled + moved : 0;
        const [dx, dz] = item.heading;
        kept.column = facing(dx * c - dz * s, dx * s + dz * c, item.walking ? kept.column : null);
        if (!sheet.ready) continue;
        const row = item.row ?? (item.walking ? Math.floor(kept.travelled / cycle * 4) % 4 : 4);
        gl.bindTexture(gl.TEXTURE_2D, sheet.texture);
        gl.uniform3f(u.center, item.x, item.y, item.z);
        gl.uniform2f(u.cell, kept.column, row);
        gl.uniform1f(u.size, size); gl.uniform1f(u.pixels, sheet.pixels);
        gl.uniform1f(u.dim, item.dim ? .85 : 0);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
      for (const key of memory.keys()) if (!seen.has(key)) memory.delete(key);
    },
    dispose() {
      alive = false;
      for (const made of atlases.values()) gl.deleteTexture(made.texture);
      gl.deleteProgram(p);
    },
  };
}
