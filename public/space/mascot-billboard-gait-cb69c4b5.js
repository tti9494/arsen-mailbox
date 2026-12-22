import { facing } from "./sprites-gait-cb69c4b5.js?v=2";
import { invitationAsset, mascotWalkRow } from "./mascot-gait-cb69c4b5.js?v=1";
import { link } from "./studio.js";

const vertex = `#version 300 es
layout(location=0) in vec2 point;
uniform mat4 camera;
uniform vec3 center, right;
uniform vec2 cell;
out vec2 uv;
void main() {
  vec2 pixel = vec2(point.x+.5, 1.-point.y)*191.+.5;
  uv = (cell*192.+pixel)/vec2(1536.,960.);
  gl_Position = camera*vec4(center + 1.7*(right*point.x+vec3(0.,point.y-.125,0.)),1.);
}`;
const fragment = `#version 300 es
precision mediump float;
uniform sampler2D art;
in vec2 uv;
out vec4 color;
void main() { color=texture(art,uv); if(color.a<.02)discard; }`;

export function mascotBillboard(gl, quad) {
  const { p, u } = link(gl, vertex, fragment), atlas = gl.createTexture();
  let wanted = "", ready = "", alive = true, column;
  return {
    load(id) {
      if (id !== wanted) {
        wanted = id; ready = "";
        if (id) {
          const image = new Image();
          image.onload = () => {
            if (!alive || wanted !== id || image.naturalWidth !== 1536 || image.naturalHeight !== 960) return;
            gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, atlas);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
            for (const key of [gl.TEXTURE_MAG_FILTER, gl.TEXTURE_MIN_FILTER]) gl.texParameteri(gl.TEXTURE_2D, key, gl.LINEAR);
            ready = id;
          };
          image.src = invitationAsset(id);
        }
      }
      return Boolean(id && ready === id);
    },
    paint(mascot, camera, yaw) {
      const c = Math.cos(yaw), s = Math.sin(yaw);
      column = facing(mascot.dx*c-mascot.dz*s, mascot.dx*s+mascot.dz*c, column);
      const row = mascotWalkRow(mascot);
      gl.useProgram(p); gl.bindVertexArray(quad.vao);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, atlas); gl.uniform1i(u.art, 2);
      gl.uniformMatrix4fv(u.camera, false, camera);
      gl.uniform3f(u.center, mascot.x, .035, mascot.z); gl.uniform3f(u.right, c, 0, -s);
      gl.uniform2f(u.cell, column, row);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    },
    dispose() { alive = false; gl.deleteTexture(atlas); gl.deleteProgram(p); },
  };
}
