import { useEffect, useRef, useState } from 'react';

export type OrbState = 'idle' | 'listening' | 'thinking' | 'speaking';

/** How the orb moves in each state: wobble, colour energy and flow speed. */
const TARGET: Record<OrbState, { amp: number; energy: number; speed: number }> = {
  idle: { amp: 0.08, energy: 0.15, speed: 0.5 },
  listening: { amp: 0.22, energy: 0.45, speed: 0.9 },
  thinking: { amp: 0.32, energy: 1, speed: 2.2 },
  speaking: { amp: 0.3, energy: 0.6, speed: 1.1 },
};

const VERTEX = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';

/**
 * A dark glass sphere with glowing ribbons of light (AutoSense orange, pink, blue and amber) that wave through it: calm
 * and thin when idle, taller, brighter and faster while the assistant works. A crisp edge, a rim light and a highlight.
 */
const FRAGMENT = `precision highp float;
uniform vec2 res;uniform float t;uniform float amp;uniform float energy;
mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}
vec3 ribbon(vec2 p,float freq,float sp,float ph,float a,float w,vec3 c){
  float y=sin(p.x*freq+t*sp+ph)*a+sin(p.x*freq*.53-t*sp*.71+ph*1.7)*a*.45;
  y*=1.-p.x*p.x*.55;
  float d=abs(p.y-y);
  float fade=smoothstep(1.05,.35,abs(p.x));
  return c*(exp(-d/w)*1.1+exp(-d/(w*4.5))*.35)*fade;
}
void main(){
  vec2 uv=(gl_FragCoord.xy-.5*res)/min(res.x,res.y)*2.;
  float px=2./min(res.x,res.y);
  float R=.96;float r=length(uv);
  float inside=1.-smoothstep(R-px*1.6,R,r);
  vec2 p=uv/R;
  vec3 col=mix(vec3(.035,.04,.075),vec3(.10,.085,.19),.5-.5*p.y);
  float A=.14+amp*.55;float W=.028+.022*energy;
  col+=ribbon(rot(.35+sin(t*.31)*.25)*p,2.3,1.0,0.,A,W,vec3(.95,.42,.11));
  col+=ribbon(rot(-.25+sin(t*.27+1.)*.3)*p,2.9,-1.25,2.1,A*.9,W*.9,vec3(1.,.31,.55));
  col+=ribbon(rot(.05+sin(t*.23+2.)*.35)*p,1.8,.8,4.2,A*1.1,W*1.1,vec3(.18,.58,1.));
  col+=ribbon(rot(-.6+sin(t*.2+3.)*.3)*p,2.5,1.1,1.0,A*.7,W*.8,vec3(1.,.69,.13))*.8;
  col+=vec3(.35,.25,.8)*exp(-length(p)*2.2)*(.12+.25*energy);
  col=1.-exp(-col*1.35);
  float rr=length(p);
  col+=smoothstep(.72,1.,rr)*vec3(.22,.2,.32)*.55;
  col+=pow(smoothstep(.5,0.,length(p-vec2(-.34,.44))),2.)*.22;
  gl_FragColor=vec4(col*inside,inside);
}`;

/**
 * The assistant's orb ("Ask the garage"): calm when idle, livelier while the customer types, fast and bright while
 * the agent works, pulsing while the answer appears. Drawn with a small WebGL shader; a CSS gradient sphere where WebGL is missing.
 * Slows almost to a stop for people who ask for reduced motion, and pauses when off screen or in a hidden tab.
 */
export function Orb({ state, size, className = '' }: { state: OrbState; size: number; className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const current = useRef(state);
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    current.current = state;
  }, [state]);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const gl = el.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false });
    const program = gl && buildProgram(gl);
    if (!gl || !program) {
      setFallback(true);
      return;
    }
    const uniform = (name: string) => gl.getUniformLocation(program, name);
    const u = { res: uniform('res'), t: uniform('t'), amp: uniform('amp'), energy: uniform('energy') };

    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    el.width = Math.round(size * dpr);
    el.height = Math.round(size * dpr);

    let visible = true;
    const io = new IntersectionObserver(([e]) => { visible = e?.isIntersecting ?? true; });
    io.observe(el);

    const cur = { ...TARGET[current.current] };
    let ampS = cur.amp;
    let t = Math.random() * 50;
    let last = performance.now();
    let frame = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      if (!visible || document.hidden) return;
      const target = TARGET[current.current];
      const k = 1 - Math.exp(-dt * 4);
      cur.amp += (target.amp - cur.amp) * k;
      cur.energy += (target.energy - cur.energy) * k;
      cur.speed += (target.speed - cur.speed) * k;
      const amp = current.current === 'speaking' ? 0.1 + 0.4 * Math.abs(Math.sin(now * 0.0095) * Math.sin(now * 0.0023 + 1)) : cur.amp;
      ampS += (amp - ampS) * Math.min(1, dt * 12);
      const slow = reduce.matches;
      t += dt * cur.speed * (slow ? 0.15 : 1);
      gl.viewport(0, 0, el.width, el.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(u.res, el.width, el.height);
      gl.uniform1f(u.t, t);
      gl.uniform1f(u.amp, slow ? ampS * 0.3 : ampS);
      gl.uniform1f(u.energy, cur.energy);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      io.disconnect();
    };
  }, [size]);

  if (fallback) return <span className={`ag-orb-fallback ag-orb-${state} ${className}`} style={{ width: size, height: size }} aria-hidden="true" />;
  return <canvas ref={canvas} className={className} style={{ width: size, height: size }} aria-hidden="true" />;
}

function buildProgram(gl: WebGLRenderingContext) {
  const shader = (type: number, source: string) => {
    const s = gl.createShader(type);
    if (!s) return null;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const vs = shader(gl.VERTEX_SHADER, VERTEX);
  const fs = shader(gl.FRAGMENT_SHADER, FRAGMENT);
  const program = gl.createProgram();
  if (!vs || !fs || !program) return null;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(program, 'p');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  return program;
}
