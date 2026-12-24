import { expect, test, type Page } from './fixtures';

// « Mon bateau »: the list of models is the real file of the build; no forecast is needed.

test.use({ serviceWorkers: 'block' });

const picker = (page: Page) => page.locator('dialog.boats');

async function openPicker(page: Page) {
  await page.goto('./?c=47.5,-3.0,9');
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  // On phones the tools live behind « Outils »
  const tools = page.getByRole('button', { name: 'Outils', exact: true });
  // The buttons come a moment after the map
  await expect(tools.or(page.locator('.toolbar [data-tool]')).filter({ visible: true }).first()).toBeVisible();
  if (await tools.isVisible()) await tools.click();
  await page.locator('.toolbar [data-tool="route"]').click();
  await page.getByTestId('my-boat').click();
  await expect(picker(page)).toBeVisible();
}

test('a common boat is found however it is typed, kept after a reload and listed first next time', async ({ page }) => {
  await openPicker(page);
  const search = picker(page).getByLabel('Chercher un modèle de bateau');
  for (const [typed, found] of [['j109', 'J/109'], ['sunfast 3300', 'Sun Fast 3300'], ['first 31.7', 'First 31.7'], ['jpk 1010', 'JPK 10.10'], ['nitro 80', 'Nitro 80'], ['pogo', /^Pogo/]] as const) {
    await search.fill(typed);
    await expect(picker(page).locator('.boats__results .boats__name').first()).toHaveText(found);
  }
  await search.fill('j109');
  await search.press('Enter');
  await expect(picker(page)).toHaveCount(0);
  await expect(page.getByTestId('my-boat')).toContainText('J/109');
  await expect(page.getByTestId('my-boat')).toBeFocused();
  await page.reload();
  await expect(page.locator('canvas.maplibregl-canvas')).toBeVisible();
  await page.locator('.toolbar [data-tool="route"]').click();
  await expect(page.getByTestId('my-boat')).toContainText('J/109');
  await page.getByTestId('my-boat').click();
  await expect(picker(page).locator('.boats__name').first()).toHaveText('J/109');
});

test('a boat without certificate is said to be missing; Escape clears the search, then closes the picker and not the tool', async ({ page }) => {
  await openPicker(page);
  const search = picker(page).getByLabel('Chercher un modèle de bateau');
  await search.fill('caparos');
  await expect(picker(page)).toContainText('Aucun modèle trouvé pour « caparos »');
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(picker(page)).toBeVisible();
  await search.press('Escape');
  await expect(picker(page)).toHaveCount(0);
  await expect(page.getByTestId('my-boat')).toBeVisible();
});

test('the crew sets how much of the polar is counted on, and a file can be imported', async ({ page }) => {
  await openPicker(page);
  await picker(page).getByText('Croisière', { exact: true }).click();
  await expect(picker(page)).toContainText('Compte sur 75');
  await picker(page).locator('input[data-import="polar"]').setInputFiles({ name: 'mienne.csv', mimeType: 'text/csv', buffer: Buffer.from('nimportequoi') });
  await expect(picker(page).getByRole('alert')).toContainText('Polaire refusée');
  await picker(page).locator('input[data-import="polar"]').setInputFiles({ name: 'mienne.csv', mimeType: 'text/csv', buffer: Buffer.from('TWA\\TWS;6;10;16\n45;4;5;6\n90;5;7;8\n150;4;6;7') });
  await expect(page.getByTestId('my-boat')).toContainText('mienne');
  await expect(page.getByTestId('my-boat')).toContainText('équipage croisière');
});

test('on a phone the picker fits, and nothing scrolls sideways', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openPicker(page);
  await expect(picker(page).locator('.boats__brand').first()).toBeVisible();
  expect(await picker(page).evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(0);
  const box = (await picker(page).locator('.boats__brand summary').first().boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
});
