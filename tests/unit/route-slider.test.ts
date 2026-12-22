import { afterEach, describe, expect, it, vi } from 'vitest';
import { guardSlider } from '../../src/tools/route-slider';

const pointer = (type: string, x: number, y: number, pointerType = 'touch') => Object.assign(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true }), { pointerType, pointerId: 1 });
function make() {
  const input = document.createElement('input');
  Object.assign(input, { type: 'range', min: '60', max: '110', value: '85' });
  const said = vi.fn();
  guardSlider(input);
  input.addEventListener('input', () => said('input', input.value));
  input.addEventListener('change', () => said('change', input.value));
  const browserSets = (v: string, type = 'input') => {
    input.value = v;
    input.dispatchEvent(new Event(type, { bubbles: true }));
  };
  return { input, said, browserSets };
}
afterEach(() => vi.useRealTimers());

describe('a slider in a panel that scrolls', () => {
  it('leaves vertical swipes to the page', () => {
    expect(make().input.style.touchAction).toBe('pan-y');
  });
  it('a vertical swipe that starts on it changes nothing', () => {
    const { input, said, browserSets } = make();
    input.dispatchEvent(pointer('pointerdown', 200, 500));
    browserSets('110');
    expect(input.value).toBe('85');
    input.dispatchEvent(pointer('pointermove', 203, 460));
    browserSets('108');
    input.dispatchEvent(pointer('pointercancel', 203, 460));
    browserSets('108', 'change');
    expect(input.value).toBe('85');
    expect(said).not.toHaveBeenCalled();
  });
  it('a horizontal swipe slides it', () => {
    const { input, said, browserSets } = make();
    input.dispatchEvent(pointer('pointerdown', 200, 500));
    input.dispatchEvent(pointer('pointermove', 220, 503));
    browserSets('95');
    expect(said).toHaveBeenLastCalledWith('input', '95');
    input.dispatchEvent(pointer('pointerup', 240, 540));
    browserSets('96', 'change');
    expect(said).toHaveBeenLastCalledWith('change', '96');
  });
  it('a thumb that starts sideways and then goes up was scrolling: the value comes back', () => {
    const { input, said, browserSets } = make();
    input.dispatchEvent(pointer('pointerdown', 200, 500));
    input.dispatchEvent(pointer('pointermove', 210, 495));
    browserSets('92');
    input.dispatchEvent(pointer('pointermove', 225, 440));
    expect(input.value).toBe('85');
    expect(said).toHaveBeenLastCalledWith('input', '85');
    browserSets('95');
    input.dispatchEvent(pointer('pointerup', 230, 400));
    browserSets('95', 'change');
    expect(input.value).toBe('85');
    expect(said).not.toHaveBeenCalledWith('change', expect.anything());
    expect(said).toHaveBeenLastCalledWith('input', '85');
  });
  it('a tap sets it, once the finger is lifted', () => {
    const { input, said, browserSets } = make();
    input.dispatchEvent(pointer('pointerdown', 200, 500));
    browserSets('100');
    expect(said).not.toHaveBeenCalled();
    input.dispatchEvent(pointer('pointerup', 201, 501));
    expect(input.value).toBe('100');
    expect(said.mock.calls).toEqual([['input', '100'], ['change', '100']]);
  });
  it('mouse and keyboard are untouched', () => {
    const { input, said, browserSets } = make();
    input.dispatchEvent(pointer('pointerdown', 200, 500, 'mouse'));
    browserSets('90');
    expect(said).toHaveBeenLastCalledWith('input', '90');
  });
});
