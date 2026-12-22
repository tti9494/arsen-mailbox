// Original low-poly models. Dimensions are in room units, measured from the seat.
// The local +Z axis always points out of the face and turns with the actor.
import { portraitFor } from "./layout.js";
import { link } from "./studio.js";

const ink = 0x302a35,
  cream = 0xffeac9,
  gold = 0xf4be57,
  rose = 0xf09784;
const coats = [
  0x689377, 0xaf6552, 0x789844, 0x7599b4, 0x787946, 0xab6a47, 0x777bb3, 0xe3ab3e, 0x8b66a5, 0xe6945b, 0x586bb1,
  0xbb5648, 0x385982, 0x809953,
];
const hairs = [
  0xc59b5e, 0xcb8558, 0xacc958, 0xdde0d9, 0x70533e, 0x8e5439, 0xc1b6cf, 0xf6cc57, 0x906398, 0xc8d957, 0xffefd7,
  0xffcc63, 0x6191ad, 0xa9cb62,
];

function wardrobe(look) {
  const head = [],
    add = (shape, color, x, y, z, w, h, d, tilt = 0) => head.push([shape, color, x, y, z, w, h, d, tilt]);
  const oval = (...args) => add(0, ...args),
    cap = (...args) => add(2, ...args);
  const ring = (...args) => add(3, ...args);
  const hair = hairs[look],
    human = [0, 3, 4, 5, 6, 8].includes(look);
  const skin = human ? cream : hair;
  oval(skin, 0, 0, 0, 0.29, 0.275, 0.255);
  const pair = (fn) => {
    fn(-1);
    fn(1);
  };
  if (human) {
    oval(hair, 0, 0.105, -0.067, 0.304, 0.235, 0.255);
    for (let i = 0; i < 4; i++) oval(hair, -0.17 + i * 0.104, 0.149 - i * 0.014, 0.16, 0.106, 0.095, 0.081, 0.25);
    pair((s) => oval(hair, s * 0.244, -0.018, -0.02, 0.079, look === 3 || look === 8 ? 0.215 : 0.114, 0.145));
  }
  if (look === 0 || look === 5) {
    oval(coats[look], -0.026, 0.24, -0.018, 0.305, 0.121, 0.258, -0.13);
    oval(coats[look], 0, 0.202, 0.17, 0.283, 0.034, 0.16, -0.07);
    oval(gold, -0.19, 0.242, 0.17, 0.041, 0.044, 0.034);
  } else if (look === 1 || look === 12) {
    pair((s) => {
      cap(hair, s * 0.224, 0.241, -0.025, 0.123, 0.19, 0.102, -s * 0.39);
      cap(look === 1 ? rose : ink, s * 0.229, 0.254, 0.047, 0.074, 0.12, 0.032, -s * 0.39);
      oval(cream, s * 0.132, -0.066, 0.165, 0.143, 0.09, 0.072, s * 0.22);
    });
    oval(look === 1 ? 0xa65d50 : ink, 0, 0.224, -0.005, 0.206, 0.089, 0.198, -0.08);
    if (look === 1) {
      oval(0xb2765e, 0, 0.185, 0.13, 0.206, 0.029, 0.116, -0.08);
      oval(gold, -0.089, 0.222, 0.159, 0.029, 0.026, 0.018);
      oval(cream, 0, -0.084, 0.202, 0.125, 0.071, 0.07);
    }
    oval(look === 1 ? ink : gold, 0, -0.054, 0.26, 0.042, 0.034, 0.033);
  } else if ([2, 7, 9, 13].includes(look)) {
    if (look === 9) {
      oval(0xe69650, 0, 0.02, -0.067, 0.34, 0.314, 0.254);
      oval(hair, 0, -0.005, 0.091, 0.25, 0.22, 0.18);
    }
    oval(0x4a804c, -0.084, 0.318, 0.008, 0.131, 0.043, 0.057, 0.48);
    oval(0x82aa51, 0.045, 0.337, 0.006, 0.061, 0.114, 0.048, -0.46);
  } else if (look === 3) {
    for (let i = 0; i < 5; i++)
      oval(
        0xf9eac5,
        -0.238 + 0.055 * Math.cos(i * 1.257),
        0.111 + 0.054 * Math.sin(i * 1.257),
        0.131,
        0.042,
        0.044,
        0.034,
      );
    oval(gold, -0.239, 0.111, 0.157, 0.032, 0.034, 0.029);
  } else if (look === 6) {
    oval(0x656589, 0, 0.186, 0, 0.38, 0.043, 0.3, -0.12);
    cap(0x6a6a98, -0.047, 0.335, -0.014, 0.243, 0.205, 0.205, 0.21);
    oval(gold, 0.115, 0.26, 0.157, 0.04, 0.044, 0.025);
  } else if (look === 8) {
    ring(0x568b84, 0, 0.067, -0.01, 0.29, 0.275, 0.13);
    pair((s) => {
      oval(0x5b8f87, s * 0.297, 0.006, -0.006, 0.072, 0.138, 0.115);
      oval(0xb89acc, s * 0.338, 0.006, 0.015, 0.043, 0.093, 0.076);
    });
  } else if (look === 10) {
    for (const [x, y, w, h] of [
      [-0.225, -0.025, 0.139, 0.143],
      [0.221, -0.034, 0.148, 0.138],
      [-0.123, 0.17, 0.142, 0.135],
      [0.059, 0.215, 0.152, 0.132],
      [0.196, 0.132, 0.112, 0.123],
    ])
      oval(skin, x, y, -0.012, w, h, 0.18);
    ring(0x423951, 0.112, 0.006, 0.251, 0.104, 0.11, 0.075);
    oval(0x51415b, 0.207, -0.103, 0.183, 0.016, 0.105, 0.018, 0.19);
  } else if (look === 11) {
    for (let i = 0; i < 10; i++) {
      const a = (i * Math.PI) / 5;
      oval(0xefaa3d, 0.276 * Math.cos(a), 0.258 * Math.sin(a), -0.067, 0.106, 0.126, 0.092, a);
    }
  }
  if (look === 4 || look === 7) {
    pair((s) => ring(look === 7 ? 0xba6648 : 0x66523b, s * 0.121, 0.008, 0.244, 0.107, 0.105, 0.071));
    oval(ink, 0, 0.018, 0.251, 0.041, 0.013, 0.014);
  }
  pair((s) => {
    const x = s * 0.112;
    oval(ink, x, 0.013, 0.239, 0.034, 0.046, 0.023);
    oval(0xfff6d7, x - 0.008, 0.028, 0.257, 0.011, 0.013, 0.009);
    oval(rose, s * 0.184, -0.061, 0.196, 0.044, 0.023, 0.023);
  });
  oval(ink, 0, -0.103, 0.235, 0.037, 0.013, 0.016);
  return { head, skin, coat: coats[look], trim: look === 10 ? 0x9accc2 : gold };
}

const wardrobes = coats.map((_, i) => wardrobe(i));
export function characterLook(person) {
  const { tile, identity } = portraitFor(person);
  return identity ? identity + 8 : tile;
}

// The same latitude mesh is built once per silhouette. Rings lie in the face plane.
function primitive(kind) {
  const vertices = [],
    indices = [],
    rows = kind === 3 ? 6 : 8,
    cols = 16;
  for (let i = 0; i <= rows; i++)
    for (let j = 0; j <= cols; j++) {
      const a = (j * Math.PI * 2) / cols,
        b = (i * Math.PI) / rows;
      const ca = Math.cos(a),
        sa = Math.sin(a),
        cb = Math.cos(b),
        sb = Math.sin(b);
      let nx = ca * sb,
        ny = cb,
        nz = sa * sb,
        x = nx,
        y = ny,
        z = nz;
      if (kind === 1) {
        const square = (n) => Math.sign(n) * Math.sqrt(Math.abs(n));
        x = square(nx);
        y = square(ny);
        z = square(nz);
        nx = x * x * x;
        ny = y * y * y;
        nz = z * z * z;
      } else if (kind === 2) {
        const radius = Math.min(1, (1 - cb) * 0.6) * sb;
        x = ca * radius * 1.55;
        z = sa * radius * 1.55;
      } else if (kind === 3) {
        const c = Math.cos(b * 2),
          s = Math.sin(b * 2);
        x = ca * (0.86 + 0.14 * c);
        y = sa * (0.86 + 0.14 * c);
        z = 0.23 * s;
        nx = ca * c;
        ny = sa * c;
        nz = s;
      }
      vertices.push(x, y, z, nx, ny, nz);
      if (i < rows && j < cols) {
        const n = i * (cols + 1) + j;
        indices.push(n, n + cols + 1, n + cols + 2, n, n + cols + 2, n + 1);
      }
    }
  return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices) };
}

const vertex = `#version 300 es
layout(location=0) in vec3 point;layout(location=1) in vec3 normal;
layout(location=2) in vec3 origin;layout(location=3) in vec3 ax;
layout(location=4) in vec3 ay;layout(location=5) in vec3 az;layout(location=6) in vec4 color;
uniform mat4 camera;out vec3 n;out vec4 tint;
void main(){gl_Position=camera*vec4(origin+ax*point.x+ay*point.y+az*point.z,1.);
 n=ax*normal.x/dot(ax,ax)+ay*normal.y/dot(ay,ay)+az*normal.z/dot(az,az);tint=color;}`;
const fragment = `#version 300 es
precision mediump float;in vec3 n;in vec4 tint;uniform vec3 roomLight;out vec4 pixel;
void main(){vec3 N=normalize(n);float diffuse=dot(N,normalize(vec3(-.48,.83,.32)));
 float light=.78+.25*diffuse+.11*max(0.,N.y);
 vec3 base=mix(vec3(dot(tint.rgb,vec3(.3,.59,.11))*.78),tint.rgb,.28+.72*tint.a);
 pixel=vec4(base*light*roomLight,1.);}`;

// Each instance is a centre, three oriented half-axes, and RGBA (A is the ON state).
export function createCharacters(gl) {
  const shader = link(gl, vertex, fragment);
  const batches = [0, 1, 2, 3].map((kind) => {
    const geo = primitive(kind),
      vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buffer = (target, data, usage) => {
      const b = gl.createBuffer();
      gl.bindBuffer(target, b);
      gl.bufferData(target, data, usage);
      return b;
    };
    const attr = (slot, width, stride, offset, instance = false) => {
      gl.enableVertexAttribArray(slot);
      gl.vertexAttribPointer(slot, width, gl.FLOAT, false, stride, offset);
      if (instance) gl.vertexAttribDivisor(slot, 1);
    };
    buffer(gl.ARRAY_BUFFER, geo.vertices, gl.STATIC_DRAW);
    attr(0, 3, 24, 0);
    attr(1, 3, 24, 12);
    buffer(gl.ELEMENT_ARRAY_BUFFER, geo.indices, gl.STATIC_DRAW);
    const data = new Float32Array(64 * 21 * 16),
      stream = buffer(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
    for (let j = 0; j < 5; j++) attr(2 + j, j === 4 ? 4 : 3, 64, j * 12, true);
    return { vao, data, stream, size: geo.indices.length, count: 0 };
  });
  return (actors, camera, light, time) => {
    for (const b of batches) b.count = 0;
    for (const { body, hip, style, working, person } of actors) {
      const look = style.look,
        { head, skin, coat, trim } = wardrobes[look];
      const sn = Math.sin(body.yaw),
        cs = Math.cos(body.yaw),
        sit = body.sit;
      function piece(kind, color, x, y, z, w, h, d, tilt = 0, pitch = 0) {
        const batch = batches[kind],
          offset = batch.count++ * 16,
          a = batch.data;
        const ct = Math.cos(tilt),
          st = Math.sin(tilt),
          cp = Math.cos(pitch),
          sp = Math.sin(pitch);
        a[offset] = body.x + cs * x + sn * z;
        a[offset + 1] = hip + y;
        a[offset + 2] = body.z - sn * x + cs * z;
        a[offset + 3] = cs * ct * w;
        a[offset + 4] = st * w;
        a[offset + 5] = -sn * ct * w;
        a[offset + 6] = (-cs * st * cp + sn * sp) * h;
        a[offset + 7] = ct * cp * h;
        a[offset + 8] = (sn * st * cp + cs * sp) * h;
        a[offset + 9] = (cs * st * sp + sn * cp) * d;
        a[offset + 10] = -ct * sp * d;
        a[offset + 11] = (-sn * st * sp + cs * cp) * d;
        a[offset + 12] = (color >> 16) / 255;
        a[offset + 13] = ((color >> 8) & 255) / 255;
        a[offset + 14] = (color & 255) / 255;
        a[offset + 15] = Number(person.on);
      }
      const rhythm = Math.sin(body.stride) * style.gait,
        typing = working && sit > 0.95;
      const lean = (typing ? 0.096 : 0.045) * sit,
        nod = typing ? 0.009 * Math.sin(time * 6 + style.phase) : 0;
      piece(1, 0x484956, 0, 0.035, 0, 0.182, 0.12, 0.137);
      piece(1, coat, 0, 0.271, lean, 0.204, 0.237, 0.143, 0, 0.07 * sit);
      piece(0, cream, 0, 0.485, lean, 0.107, 0.085, 0.091);
      piece(0, trim, 0, 0.405, 0.128 + lean, 0.137, 0.055, 0.055);
      piece(2, trim, 0.056, 0.327, 0.157 + lean, 0.04, 0.084, 0.026, 0.3);
      if (look === 1) {
        piece(1, 0x624437, 0.007, 0.273, 0.151 + lean, 0.021, 0.239, 0.012, -0.74);
        piece(1, 0x82523d, 0.155, 0.117, 0.083 + lean, 0.09, 0.078, 0.075, -0.08);
        piece(1, cream, 0.15, 0.145, 0.16 + lean, 0.065, 0.038, 0.01, -0.08);
        piece(0, 0xac6044, 0.144, 0.102, -0.172, 0.107, 0.193, 0.118, -0.67, Math.PI * 0.22);
        piece(0, cream, 0.213, 0.21, -0.235, 0.077, 0.09, 0.082, -0.66);
      }
      piece(1, cream, -0.105, 0.303, 0.143 + lean, 0.051, 0.032, 0.012);
      for (const y of [0.19, 0.255]) piece(0, trim, 0, y, 0.148 + lean, 0.014, 0.014, 0.012);
      for (const [kind, color, x, y, z, w, h, d, tilt] of head)
        piece(kind, color, x, y + 0.717 + nod, z + lean, w, h, d, tilt);
      for (const side of [-1, 1]) {
        const wave = side * rhythm,
          tap = typing ? Math.sin(time * 10 + style.phase + side * 1.57) : 0;
        function limb(x, y, z, length, angle, width, color, shape = 0) {
          const dy = -Math.cos(angle) * length,
            dz = Math.sin(angle) * length;
          piece(shape, color, x, y + dy / 2, z + dz / 2, width, length / 2 + 0.025, width, 0, -angle);
          return [y + dy, z + dz];
        }
        const lift = wave * 0.67 * (1 - sit) + sit * 1.46;
        const [ky, kz] = limb(side * 0.105, -0.015, 0, 0.3, lift, 0.083, 0x4a505a, 1);
        const [ay, az] = limb(
          side * 0.105,
          ky,
          kz,
          0.285,
          lift - sit * 1.46 - Math.max(0, -wave) * 0.91 * (1 - sit),
          0.066,
          0x424650,
        );
        piece(1, 0x52433d, side * 0.105, Math.max(0.082 - hip, ay - 0.025), az + 0.041, 0.081, 0.061, 0.127);
        const arm = -wave * 0.68 * (1 - sit) + sit * (typing ? 0.77 : 0.34) + tap * 0.08;
        const fore = arm + 0.29 + sit * (typing ? 0.9 : 0.58) + tap * 0.14;
        const [ey, ez] = limb(side * 0.21, 0.45, lean, 0.245, arm, 0.086, coat);
        const [wy, wz] = limb(side * 0.224, ey, ez, 0.247, fore, 0.069, coat);
        piece(0, trim, side * 0.224, wy + 0.013, wz - 0.025, 0.068, 0.055, 0.064);
        piece(0, skin, side * 0.224, wy, wz + 0.031, 0.066, 0.054, 0.08);
      }
    }
    gl.useProgram(shader.p);
    gl.uniformMatrix4fv(shader.u.camera, false, camera);
    gl.uniform3fv(shader.u.roomLight, light);
    for (const b of batches) {
      if (!b.count) continue;
      gl.bindVertexArray(b.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, b.stream);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, b.data, 0, b.count * 16);
      gl.drawElementsInstanced(gl.TRIANGLES, b.size, gl.UNSIGNED_SHORT, 0, b.count);
    }
  };
}
