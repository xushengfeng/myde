//! WebBench 的 smallpt 核心，按 MyDE 算力 Wasm ABI 改写。
//!
//! 输入在 IO_IN：samples, x, y, width, height（5 个 little-endian u32）。
//! 输出在 IO_OUT：射线交叉计数 u32 + RGB 像素（width * height * 3）。
//! 入口无参数，返回 0 表示成功。

use std::f64::consts::PI;
use std::ptr;

const IMG_W: i32 = 1024;
const IMG_H: i32 = 768;
const TILE_W: usize = 32;
const TILE_H: usize = 24;
const PIXELS: usize = TILE_W * TILE_H * 3;
// 官方 renderBlock 的 y 循环是闭区间，24 行会实际跑 25 行；多出的一行计入 count，不写入输出。
const BLOCK: usize = TILE_W * (TILE_H + 1);
const IO_IN: usize = 2 * 1024 * 1024;
const IO_OUT: usize = IO_IN + 64;

#[derive(Clone, Copy, Default)]
struct Vec3 {
    x: f64,
    y: f64,
    z: f64,
}

impl Vec3 {
    const fn new(x: f64, y: f64, z: f64) -> Self {
        Self { x, y, z }
    }

    fn add(self, b: Self) -> Self {
        Self::new(self.x + b.x, self.y + b.y, self.z + b.z)
    }

    fn sub(self, b: Self) -> Self {
        Self::new(self.x - b.x, self.y - b.y, self.z - b.z)
    }

    fn mul(self, b: f64) -> Self {
        Self::new(self.x * b, self.y * b, self.z * b)
    }

    fn mult(self, b: Self) -> Self {
        Self::new(self.x * b.x, self.y * b.y, self.z * b.z)
    }

    fn cross(self, b: Self) -> Self {
        Self::new(
            self.y * b.z - self.z * b.y,
            self.z * b.x - self.x * b.z,
            self.x * b.y - self.y * b.x,
        )
    }

    fn dot(self, b: Self) -> f64 {
        self.x * b.x + self.y * b.y + self.z * b.z
    }

    fn norm(self) -> Self {
        let inv = 1.0 / self.dot(self).sqrt();
        self.mul(inv)
    }
}

#[derive(Clone, Copy)]
struct Ray {
    o: Vec3,
    d: Vec3,
}

#[derive(Clone, Copy)]
enum Refl {
    Diff,
    Spec,
    Refr,
}

#[derive(Clone, Copy)]
struct Sphere {
    rad: f64,
    p: Vec3,
    e: Vec3,
    c: Vec3,
    refl: Refl,
}

impl Sphere {
    const fn new(rad: f64, p: Vec3, e: Vec3, c: Vec3, refl: Refl) -> Self {
        Self { rad, p, e, c, refl }
    }

    fn intersect(self, r: Ray) -> f64 {
        let op = self.p.sub(r.o);
        let b = op.dot(r.d);
        let det = b * b - op.dot(op) + self.rad * self.rad;
        if det < 0.0 {
            return 0.0;
        }
        let det = det.sqrt();
        let t = b - det;
        if t > 1e-4 {
            return t;
        }
        let t = b + det;
        if t > 1e-4 {
            t
        } else {
            0.0
        }
    }
}

const SPHERES: [Sphere; 9] = [
    Sphere::new(
        1e5,
        Vec3::new(1e5 + 1.0, 40.8, 81.6),
        Vec3::new(0.0, 0.0, 0.0),
        Vec3::new(0.75, 0.25, 0.25),
        Refl::Diff,
    ),
    Sphere::new(
        1e5,
        Vec3::new(-1e5 + 99.0, 40.8, 81.6),
        Vec3::new(0.0, 0.0, 0.0),
        Vec3::new(0.25, 0.25, 0.75),
        Refl::Diff,
    ),
    Sphere::new(
        1e5,
        Vec3::new(50.0, 40.8, 1e5),
        Vec3::new(0.0, 0.0, 0.0),
        Vec3::new(0.75, 0.75, 0.75),
        Refl::Diff,
    ),
    Sphere::new(
        1e5,
        Vec3::new(50.0, 40.8, -1e5 + 170.0),
        Vec3::new(0.0, 0.0, 0.0),
        Vec3::new(0.0, 0.0, 0.0),
        Refl::Diff,
    ),
    Sphere::new(
        1e5,
        Vec3::new(50.0, 1e5, 81.6),
        Vec3::new(0.0, 0.0, 0.0),
        Vec3::new(0.75, 0.75, 0.75),
        Refl::Diff,
    ),
    Sphere::new(
        1e5,
        Vec3::new(50.0, -1e5 + 81.6, 81.6),
        Vec3::new(0.0, 0.0, 0.0),
        Vec3::new(0.75, 0.75, 0.75),
        Refl::Diff,
    ),
    Sphere::new(
        16.5,
        Vec3::new(27.0, 16.5, 47.0),
        Vec3::new(0.0, 0.0, 0.0),
        Vec3::new(0.999, 0.999, 0.999),
        Refl::Spec,
    ),
    Sphere::new(
        16.5,
        Vec3::new(73.0, 16.5, 78.0),
        Vec3::new(0.0, 0.0, 0.0),
        Vec3::new(0.999, 0.999, 0.999),
        Refl::Refr,
    ),
    Sphere::new(
        600.0,
        Vec3::new(50.0, 681.6 - 0.27, 81.6),
        Vec3::new(12.0, 12.0, 12.0),
        Vec3::new(0.0, 0.0, 0.0),
        Refl::Diff,
    ),
];

fn clamp(x: f64) -> f64 {
    if x < 0.0 {
        0.0
    } else if x > 1.0 {
        1.0
    } else {
        x
    }
}

fn to_byte(x: f64) -> u8 {
    (clamp(x).powf(1.0 / 2.2) * 255.0 + 0.5) as u8
}

fn intersect(r: Ray, t: &mut f64, id: &mut usize) -> bool {
    let inf = 1e20;
    *t = inf;
    for i in (0..SPHERES.len()).rev() {
        let d = SPHERES[i].intersect(r);
        if d != 0.0 && d < *t {
            *t = d;
            *id = i;
        }
    }
    *t < inf
}

fn erand48(xi: &mut [u16; 3]) -> f64 {
    // glibc erand48 的数组顺序是低位在前：x = xi[2] << 32 | xi[1] << 16 | xi[0]。
    let mut x = ((xi[2] as u64) << 32) | ((xi[1] as u64) << 16) | xi[0] as u64;
    x = 0x5DEECE66D_u64.wrapping_mul(x).wrapping_add(0xB) & 0xFFFF_FFFF_FFFF;
    xi[0] = x as u16;
    xi[1] = (x >> 16) as u16;
    xi[2] = (x >> 32) as u16;
    x as f64 / 281_474_976_710_656.0
}

fn radiance_iterative(mut r: Ray, mut depth: i32, xi: &mut [u16; 3], count: &mut u32) -> Vec3 {
    let mut cl = Vec3::default();
    let mut cf = Vec3::new(1.0, 1.0, 1.0);
    loop {
        *count = count.wrapping_add(1);
        let mut t = 0.0;
        let mut id = 0;
        if !intersect(r, &mut t, &mut id) {
            return cl;
        }
        let obj = SPHERES[id];
        let x = r.o.add(r.d.mul(t));
        let n = x.sub(obj.p).norm();
        let nl = if n.dot(r.d) < 0.0 { n } else { n.mul(-1.0) };
        let mut f = obj.c;
        let p = if f.x > f.y && f.x > f.z {
            f.x
        } else if f.y > f.z {
            f.y
        } else {
            f.z
        };
        cl = cl.add(cf.mult(obj.e));
        depth += 1;
        if depth > 5 {
            if erand48(xi) < p {
                f = f.mul(1.0 / p);
            } else {
                return cl;
            }
        }
        cf = cf.mult(f);
        match obj.refl {
            Refl::Diff => {
                let r1 = 2.0 * PI * erand48(xi);
                let r2 = erand48(xi);
                let r2s = r2.sqrt();
                let w = nl;
                let u = if w.x.abs() > 0.1 {
                    Vec3::new(0.0, 1.0, 0.0)
                } else {
                    Vec3::new(1.0, 0.0, 0.0)
                };
                let u = u.cross(w).norm();
                let v = w.cross(u);
                let d = u
                    .mul(r1.cos() * r2s)
                    .add(v.mul(r1.sin() * r2s))
                    .add(w.mul((1.0 - r2).sqrt()))
                    .norm();
                r = Ray { o: x, d };
            }
            Refl::Spec => {
                let d = r.d.sub(n.mul(2.0 * n.dot(r.d)));
                r = Ray { o: x, d };
            }
            Refl::Refr => {
                let refl_ray = Ray {
                    o: x,
                    d: r.d.sub(n.mul(2.0 * n.dot(r.d))),
                };
                let into = n.dot(nl) > 0.0;
                let nc = 1.0;
                let nt = 1.5;
                let nnt = if into { nc / nt } else { nt / nc };
                let ddn = r.d.dot(nl);
                let cos2t = 1.0 - nnt * nnt * (1.0 - ddn * ddn);
                if cos2t < 0.0 {
                    r = refl_ray;
                    continue;
                }
                let tdir =
                    r.d.mul(nnt)
                        .sub(n.mul((if into { 1.0 } else { -1.0 }) * (ddn * nnt + cos2t.sqrt())))
                        .norm();
                let a = nt - nc;
                let b = nt + nc;
                let r0 = a * a / (b * b);
                let c = 1.0 - (if into { -ddn } else { tdir.dot(n) });
                let re = r0 + (1.0 - r0) * c * c * c * c * c;
                let tr = 1.0 - re;
                let p = 0.25 + 0.5 * re;
                let rp = re / p;
                let tp = tr / (1.0 - p);
                if erand48(xi) < p {
                    cf = cf.mul(rp);
                    r = refl_ray;
                } else {
                    cf = cf.mul(tp);
                    r = Ray { o: x, d: tdir };
                }
            }
        }
    }
}

fn render_block(
    samples: i32,
    x_start: i32,
    y_start: i32,
    width: i32,
    height: i32,
) -> (u32, [u8; PIXELS]) {
    let cam = Ray {
        o: Vec3::new(50.0, 50.0, 295.6),
        d: Vec3::new(0.0, -0.042612, -1.0).norm(),
    };
    let cx = Vec3::new(IMG_W as f64 * 0.5135 / IMG_H as f64, 0.0, 0.0);
    let cy = cx.cross(cam.d).norm().mul(0.5135);

    let mut block = [Vec3::default(); BLOCK];
    let mut count = 0u32;

    let y_end = IMG_H - y_start - 1 - height;
    let mut yi = 0usize;
    let mut y = IMG_H - y_start - 1;
    while y >= y_end {
        let mut xi_rand = [0u16, 0u16, (y.wrapping_mul(y).wrapping_mul(y)) as u16];
        let mut x = x_start;
        let mut xi = 0usize;
        while x < x_start + width {
            let ii = yi * width as usize + xi;
            for sy in 0..2 {
                for sx in 0..2 {
                    let mut r = Vec3::default();
                    for _ in 0..samples {
                        let r1 = 2.0 * erand48(&mut xi_rand);
                        let dx = if r1 < 1.0 {
                            r1.sqrt() - 1.0
                        } else {
                            1.0 - (2.0 - r1).sqrt()
                        };
                        let r2 = 2.0 * erand48(&mut xi_rand);
                        let dy = if r2 < 1.0 {
                            r2.sqrt() - 1.0
                        } else {
                            1.0 - (2.0 - r2).sqrt()
                        };
                        let d = cx
                            .mul(((sx as f64 + 0.5 + dx) / 2.0 + x as f64) / IMG_W as f64 - 0.5)
                            .add(cy.mul(
                                ((sy as f64 + 0.5 + dy) / 2.0 + y as f64) / IMG_H as f64 - 0.5,
                            ))
                            .add(cam.d);
                        let rad = radiance_iterative(
                            Ray {
                                o: cam.o.add(d.mul(140.0)),
                                d: d.norm(),
                            },
                            0,
                            &mut xi_rand,
                            &mut count,
                        );
                        r = r.add(rad.mul(1.0 / samples as f64));
                    }
                    block[ii] =
                        block[ii].add(Vec3::new(clamp(r.x), clamp(r.y), clamp(r.z)).mul(0.25));
                }
            }
            x += 1;
            xi += 1;
        }
        y -= 1;
        yi += 1;
    }

    let mut pixels = [0u8; PIXELS];
    for i in 0..TILE_W * TILE_H {
        pixels[i * 3] = to_byte(block[i].x);
        pixels[i * 3 + 1] = to_byte(block[i].y);
        pixels[i * 3 + 2] = to_byte(block[i].z);
    }
    (count, pixels)
}

unsafe fn read_u32(addr: usize) -> u32 {
    ptr::read_unaligned(addr as *const u32)
}

#[no_mangle]
pub extern "C" fn run() -> i32 {
    unsafe {
        let samples = read_u32(IO_IN) as i32;
        let x = read_u32(IO_IN + 4) as i32;
        let y = read_u32(IO_IN + 8) as i32;
        let width = read_u32(IO_IN + 12) as i32;
        let height = read_u32(IO_IN + 16) as i32;
        let (count, pixels) = render_block(samples, x, y, width, height);
        ptr::write_unaligned(IO_OUT as *mut u32, count);
        ptr::copy_nonoverlapping(pixels.as_ptr(), (IO_OUT + 4) as *mut u8, PIXELS);
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_a_tile() {
        let (count, pixels) = render_block(1, 0, 0, 32, 24);
        assert_eq!(count, 26383);
        assert!(pixels.iter().any(|value| *value != 0));
    }
}
