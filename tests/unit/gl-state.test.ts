import { describe, expect, it, vi } from 'vitest';
import { rememberGlState } from '../../src/map/gl-state';

const GL = { FRAMEBUFFER: 0x8d40, DRAW_FRAMEBUFFER: 0x8ca9, READ_FRAMEBUFFER: 0x8ca8, FRAMEBUFFER_BINDING: 0x8ca6, VIEWPORT: 0x0ba2, BLEND_SRC_RGB: 0x80c9, BLEND_DST_RGB: 0x80c8, BLEND_SRC_ALPHA: 0x80cb, BLEND_DST_ALPHA: 0x80ca, COLOR_WRITEMASK: 0x0c23, MAX_TEXTURE_SIZE: 0x0d33, BLEND: 0x0be2, ONE: 1, ZERO: 0, SRC_ALPHA: 0x302 };

/** A context that keeps its state itself, and counts the questions that would wait for the GPU. */
function fakeGl() {
  const canvas = new EventTarget();
  const state: Record<number, unknown> = { [GL.FRAMEBUFFER_BINDING]: null, [GL.VIEWPORT]: new Int32Array([0, 0, 300, 150]), [GL.BLEND_SRC_RGB]: 1, [GL.BLEND_DST_RGB]: 0, [GL.BLEND_SRC_ALPHA]: 1, [GL.BLEND_DST_ALPHA]: 0, [GL.COLOR_WRITEMASK]: [true, true, true, true], [GL.MAX_TEXTURE_SIZE]: 4096 };
  const on = new Set<number>();
  const asked = vi.fn();
  const blend = (a: number, b: number, c: number, d: number) => Object.assign(state, { [GL.BLEND_SRC_RGB]: a, [GL.BLEND_DST_RGB]: b, [GL.BLEND_SRC_ALPHA]: c, [GL.BLEND_DST_ALPHA]: d });
  const gl = {
    ...GL,
    canvas,
    getParameter: (n: number) => (asked(n), state[n]),
    isEnabled: (c: number) => (asked(c), on.has(c)),
    enable: (c: number) => void on.add(c),
    disable: (c: number) => void on.delete(c),
    viewport: (...v: number[]) => void (state[GL.VIEWPORT] = new Int32Array(v)),
    bindFramebuffer: (t: number, f: unknown) => void (t !== GL.READ_FRAMEBUFFER && (state[GL.FRAMEBUFFER_BINDING] = f)),
    deleteFramebuffer: (f: unknown) => void (state[GL.FRAMEBUFFER_BINDING] === f && (state[GL.FRAMEBUFFER_BINDING] = null)),
    blendFunc: (s: number, d: number) => void blend(s, d, s, d),
    blendFuncSeparate: (a: number, b: number, c: number, d: number) => void blend(a, b, c, d),
    colorMask: (...m: boolean[]) => void (state[GL.COLOR_WRITEMASK] = m)
  };
  rememberGlState(gl as unknown as WebGL2RenderingContext);
  return { gl, asked, state, canvas };
}

describe('state of the graphics context, answered without waiting for the GPU', () => {
  it('says what was last set, and does not ask the GPU', () => {
    const { gl, asked } = fakeGl();
    const target = {};
    gl.bindFramebuffer(GL.FRAMEBUFFER, target);
    gl.viewport(1, 2, 30, 40);
    gl.blendFuncSeparate(GL.SRC_ALPHA, GL.ONE, GL.ONE, GL.ZERO);
    gl.colorMask(true, false, true, false);
    gl.enable(GL.BLEND);
    expect(gl.getParameter(GL.FRAMEBUFFER_BINDING)).toBe(target);
    expect([...(gl.getParameter(GL.VIEWPORT) as Int32Array)]).toEqual([1, 2, 30, 40]);
    expect([GL.BLEND_SRC_RGB, GL.BLEND_DST_RGB, GL.BLEND_SRC_ALPHA, GL.BLEND_DST_ALPHA].map(gl.getParameter)).toEqual([GL.SRC_ALPHA, GL.ONE, GL.ONE, GL.ZERO]);
    expect(gl.getParameter(GL.COLOR_WRITEMASK)).toEqual([true, false, true, false]);
    expect(gl.isEnabled(GL.BLEND)).toBe(true);
    gl.disable(GL.BLEND);
    gl.blendFunc(GL.ONE, GL.ZERO);
    expect(gl.isEnabled(GL.BLEND)).toBe(false);
    expect(gl.getParameter(GL.BLEND_SRC_ALPHA)).toBe(GL.ONE);
    expect(asked).not.toHaveBeenCalled();
  });

  it('asks once for what it has not seen set, each time for anything else', () => {
    const { gl, asked } = fakeGl();
    expect([...(gl.getParameter(GL.VIEWPORT) as Int32Array)]).toEqual([0, 0, 300, 150]);
    gl.getParameter(GL.VIEWPORT);
    expect(asked).toHaveBeenCalledTimes(1);
    gl.getParameter(GL.MAX_TEXTURE_SIZE);
    gl.getParameter(GL.MAX_TEXTURE_SIZE);
    expect(asked).toHaveBeenCalledTimes(3);
  });

  it('gives a copy: a caller that changes it does not change what is remembered', () => {
    const { gl } = fakeGl();
    gl.viewport(0, 0, 10, 10);
    (gl.getParameter(GL.VIEWPORT) as Int32Array)[2] = 99;
    expect((gl.getParameter(GL.VIEWPORT) as Int32Array)[2]).toBe(10);
  });

  it('a target for reading only is not the one drawn to; a deleted one is let go', () => {
    const { gl } = fakeGl();
    const drawn = {};
    gl.bindFramebuffer(GL.DRAW_FRAMEBUFFER, drawn);
    gl.bindFramebuffer(GL.READ_FRAMEBUFFER, {});
    expect(gl.getParameter(GL.FRAMEBUFFER_BINDING)).toBe(drawn);
    gl.deleteFramebuffer(drawn);
    expect(gl.getParameter(GL.FRAMEBUFFER_BINDING)).toBeNull();
  });

  it('forgets everything when the phone takes the context away or gives it back', () => {
    for (const event of ['webglcontextlost', 'webglcontextrestored']) {
      const { gl, state, canvas } = fakeGl();
      gl.viewport(0, 0, 10, 10);
      gl.enable(GL.BLEND);
      state[GL.VIEWPORT] = new Int32Array([0, 0, 300, 150]);
      canvas.dispatchEvent(new Event(event));
      expect((gl.getParameter(GL.VIEWPORT) as Int32Array)[2]).toBe(300);
    }
  });

  it('is put in place once per context', () => {
    const { gl } = fakeGl();
    const { getParameter } = gl;
    rememberGlState(gl as unknown as WebGL2RenderingContext);
    expect(gl.getParameter).toBe(getParameter);
  });
});
