/**
 * The state of the graphics context, answered from memory.
 *
 * At every frame of the wind particles the weather library asks the context for its viewport, its
 * target and its blending, to put them back afterwards. Each question makes the page wait until the
 * GPU has caught up: it was 40 % of the work of a map at rest. Everything that sets these goes
 * through the same object, so what was last set is known here and nobody has to wait.
 */

import type { Map as MapLibreMap } from 'maplibre-gl';

const done = new WeakSet<WebGL2RenderingContext>();

/** The same for the context of a map. */
export function rememberMapGlState(map: MapLibreMap): void {
  const gl = map.getCanvas().getContext('webgl2');
  if (gl) rememberGlState(gl);
}

export function rememberGlState(gl: WebGL2RenderingContext): void {
  if (done.has(gl)) return;
  done.add(gl);
  const values = new Map<GLenum, unknown>();
  const enabled = new Map<GLenum, boolean>();
  const kept = new Set<GLenum>([gl.FRAMEBUFFER_BINDING, gl.VIEWPORT, gl.BLEND_SRC_RGB, gl.BLEND_DST_RGB, gl.BLEND_SRC_ALPHA, gl.BLEND_DST_ALPHA, gl.COLOR_WRITEMASK]);

  /** Runs `note` after each call of a method of the context. */
  const after = <K extends 'viewport' | 'bindFramebuffer' | 'deleteFramebuffer' | 'blendFunc' | 'blendFuncSeparate' | 'colorMask' | 'enable' | 'disable'>(name: K, note: (...args: Parameters<WebGL2RenderingContext[K]>) => void) => {
    const own = gl[name].bind(gl) as (...args: Parameters<WebGL2RenderingContext[K]>) => void;
    gl[name] = ((...args: Parameters<WebGL2RenderingContext[K]>) => {
      own(...args);
      note(...args);
    }) as WebGL2RenderingContext[K];
  };
  const blend = (srcRgb: GLenum, dstRgb: GLenum, srcAlpha: GLenum, dstAlpha: GLenum) => {
    values.set(gl.BLEND_SRC_RGB, srcRgb).set(gl.BLEND_DST_RGB, dstRgb).set(gl.BLEND_SRC_ALPHA, srcAlpha).set(gl.BLEND_DST_ALPHA, dstAlpha);
  };
  after('viewport', (x, y, w, h) => values.set(gl.VIEWPORT, new Int32Array([x, y, w, h])));
  after('bindFramebuffer', (target, framebuffer) => {
    if (target !== gl.READ_FRAMEBUFFER) values.set(gl.FRAMEBUFFER_BINDING, framebuffer);
  });
  after('deleteFramebuffer', (framebuffer) => {
    if (values.get(gl.FRAMEBUFFER_BINDING) === framebuffer) values.delete(gl.FRAMEBUFFER_BINDING);
  });
  after('blendFunc', (src, dst) => blend(src, dst, src, dst));
  after('blendFuncSeparate', blend);
  after('colorMask', (...mask) => values.set(gl.COLOR_WRITEMASK, mask));
  after('enable', (cap) => enabled.set(cap, true));
  after('disable', (cap) => enabled.set(cap, false));

  const ask = gl.getParameter.bind(gl);
  gl.getParameter = (name: GLenum) => {
    if (!kept.has(name)) return ask(name);
    if (!values.has(name)) values.set(name, ask(name));
    const value = values.get(name);
    return value instanceof Int32Array || Array.isArray(value) ? value.slice() : value;
  };
  const askEnabled = gl.isEnabled.bind(gl);
  gl.isEnabled = (cap: GLenum) => {
    if (!enabled.has(cap)) enabled.set(cap, askEnabled(cap));
    return enabled.get(cap)!;
  };

  const forget = () => {
    values.clear();
    enabled.clear();
  };
  gl.canvas.addEventListener('webglcontextlost', forget, { capture: true });
  gl.canvas.addEventListener('webglcontextrestored', forget, { capture: true });
}
