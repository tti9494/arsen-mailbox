// 위에서 내려다본 공간 그림. 3D 모델의 면을 그대로 납작하게 칠하므로 3D를 못 여는 기기에서도 내 색이 보인다.
import { buildOffice } from "./model.js";

const made = new Map();
/** 27×18칸(plan의 바탕 그림과 같은 크기). 같은 자료는 한 번만 그린다. */
export function floorPicture(scene) {
  const key = JSON.stringify(scene);
  if (made.has(key)) return made.get(key);
  const data = buildOffice(scene), width = 1080, height = 720, scale = width / 27, faces = [];
  for (let i = 0; i < data.length; i += 30) {
    if (data[i + 4] < .35) continue; // 위를 보는 면만
    faces.push([Math.max(data[i + 1], data[i + 11], data[i + 21]), i]);
  }
  faces.sort((a, b) => a[0] - b[0]);
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  const g = canvas.getContext("2d"), light = scene.light ?? [1, 1, 1];
  g.fillStyle = scene.swatch?.[1] ?? "#4d4a42";
  g.fillRect(0, 0, width, height);
  for (const [, i] of faces) {
    const shade = data[i + 9] === 5 ? 1.05 : .78 + .22 * data[i + 4];
    const color = `rgb(${[0, 1, 2].map((n) => Math.min(255, Math.round(data[i + 6 + n] * 255 * shade * light[n]))).join(" ")})`;
    g.fillStyle = g.strokeStyle = color;
    g.lineWidth = .6;
    g.beginPath();
    for (let n = 0; n < 3; n++) g.lineTo((data[i + n * 10] + 13.5) * scale, (data[i + n * 10 + 2] + 9) * scale);
    g.closePath(); g.fill(); g.stroke();
  }
  // 화면 보안 규칙이 data: 그림을 막으므로 blob: 주소로 준다.
  // shortcut: 주소를 되돌려 주지 않아 새로 고칠 때까지 장당 약 60KB가 남음, 3D를 못 여는 기기에서 오래 꾸미는 일이 많아지면 해제를 넣는다.
  const bytes = Uint8Array.from(atob(canvas.toDataURL("image/webp", .86).split(",")[1]), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes]));
  if (made.size > 30) made.delete(made.keys().next().value);
  made.set(key, url);
  return url;
}
