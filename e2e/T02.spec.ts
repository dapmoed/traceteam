import { test, expect } from '@playwright/test';

test('T02 synthetic workspace is projected to the interface', async ({ page }) => {
  await page.goto('/');
  const node = page.getByTestId('workspace-demo');
  await expect(node).toBeVisible();
  await expect(node).toHaveAttribute('data-people', '10');
  await expect(node).toHaveAttribute('data-active', '100');
});
