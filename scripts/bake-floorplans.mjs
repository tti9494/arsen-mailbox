// Run from the repository root with Node and cwebp. Both views use buildOffice and the room_scene palette.
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { buildOffice } from "../public/space/model.js";

const scale = 40, width = 27 * scale, height = 18 * scale;
for (const file of readdirSync("public/space/themes").filter(name => name.endsWith(".json"))) {
  const theme = JSON.parse(readFileSync("public/space/themes/" + file));
  const mesh = buildOffice(theme), pixels = Buffer.alloc(width * height * 3);
  const depth = new Float32Array(width * height).fill(-10);
  for (let i = 0; i < mesh.length; i += 30) {
    const points = [i, i + 10, i + 20].map(j => [
      (mesh[j] + 13.5) * scale, (mesh[j+2] + 9 - .14 * mesh[j+1]) * scale, mesh[j+1],
    ]);
    const [[ax,ay,az],[bx,by,bz],[cx,cy,cz]] = points;
    const det = (by-cy)*(ax-cx) + (cx-bx)*(ay-cy);
    if (Math.abs(det) < .001) continue;
    const cols = points.map(p=>p[0]), rows = points.map(p=>p[1]);
    const xmin=Math.max(0,Math.floor(Math.min(...cols))), xmax=Math.min(width-1,Math.ceil(Math.max(...cols)));
    const ymin=Math.max(0,Math.floor(Math.min(...rows))), ymax=Math.min(height-1,Math.ceil(Math.max(...rows)));
    const light = .76 + .22*Math.abs(mesh[i+4]) + .15*mesh[i+3] - .12*mesh[i+5];
    for(let y=ymin;y<=ymax;y++) for(let x=xmin;x<=xmax;x++) {
      const u=((by-cy)*(x+.5-cx)+(cx-bx)*(y+.5-cy))/det;
      const v=((cy-ay)*(x+.5-cx)+(ax-cx)*(y+.5-cy))/det;
      if(u<0 || v<0 || u+v>1) continue;
      const p=y*width+x, h=u*az+v*bz+(1-u-v)*cz;
      if(h<depth[p]) continue;
      depth[p]=h;
      const mat=mesh[i+9], grain=mat===1 ? .97+.025*Math.sin(y*1.5+2*Math.sin(x*.031)+Math.sin(y*.18)) : 1;
      const seam=h<.12 && (mat===4 ? (x%40<2 || y%40<2) : (y%19<1 || (x+53*Math.floor(y/19))%148<1));
      for(let c=0;c<3;c++) pixels[p*3+c]=Math.min(255,Math.round(255*mesh[i+6+c]*light*grain*(seam?.89:1)));
    }
  }
  for(let y=0;y<height;y++) for(let x=0;x<width;x++){
    const p=y*width+x;
    if(depth[p]===-10){for(let c=0;c<3;c++)pixels[p*3+c]=parseInt(theme.swatch[1].slice(1+c*2,3+c*2),16)*.59;continue;}
    let shade=1;
    for(const d of [2,5,10,18,28]) if(x>=d&&y>=d && depth[(y-d)*width+x-d]>depth[p]+d/33)shade-=.055;
    for(let c=0;c<3;c++)pixels[p*3+c]*=shade;
  }
  const name=file.replace(".json",".webp");
  execFileSync("cwebp",["-quiet","-q","88","-o","public/space/themes/"+name,"--","-"],{
    input:Buffer.concat([Buffer.from('P6\n'+width+' '+height+'\n255\n'),pixels]),
  });
}
