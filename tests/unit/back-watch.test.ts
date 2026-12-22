// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { BackGuard } from '../../src/ui/back-guard';

it('sees a dialog that opens long after the click, once its code has arrived', async () => {
  document.body.innerHTML = '<dialog></dialog>';
  const dialog = document.querySelector('dialog')!;
  const guard = new BackGuard(window, [{ isOpen: () => dialog.hasAttribute('open'), close: () => dialog.removeAttribute('open') }], () => '/');
  guard.watch(document.body);
  dialog.setAttribute('open', '');
  await Promise.resolve();
  expect(history.state).toEqual({ kornogBack: true });
});
