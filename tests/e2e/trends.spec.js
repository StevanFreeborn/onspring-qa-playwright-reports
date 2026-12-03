import { expect } from '@playwright/test';
import { test } from './fixtures';

test.describe('trends page', () => {
  test('it should display a trends nav link for users with the user role', async ({
    userWithUserRole,
  }) => {
    await userWithUserRole.goto('/');

    const trendsLink = userWithUserRole.getByRole('link', {
      name: 'Trends',
      exact: true,
    });

    await expect(trendsLink).toBeVisible();
    await expect(trendsLink).toHaveAttribute('href', '/trends');
  });

  test('it should open the trends page from the nav link', async ({
    userWithUserRole,
  }) => {
    await userWithUserRole.goto('/');

    await userWithUserRole.getByRole('link', { name: 'Trends' }).click();

    await expect(userWithUserRole).toHaveURL('/trends');
    await expect(
      userWithUserRole.getByRole('heading', { name: 'Test Trends' })
    ).toBeVisible();
  });

  test('it should not display a trends nav link for users without the user role', async ({
    userWithNoRole,
  }) => {
    await userWithNoRole.goto('/');

    const trendsLink = userWithNoRole.getByRole('link', {
      name: 'Trends',
      exact: true,
    });

    await expect(trendsLink).toBeHidden();
  });

  test('it should display the trend filters', async ({ userWithUserRole }) => {
    await userWithUserRole.goto('/trends');

    await expect(
      userWithUserRole.getByRole('heading', {
        name: 'Test Trends',
        exact: true,
      })
    ).toBeVisible();
    await expect(userWithUserRole.getByLabel('Environment')).toBeVisible();
    await expect(userWithUserRole.getByLabel('Workflow')).toBeVisible();
    await expect(userWithUserRole.getByLabel('Project')).toBeVisible();
    await expect(userWithUserRole.getByLabel('Start Date')).toBeVisible();
    await expect(userWithUserRole.getByLabel('End Date')).toBeVisible();
    await expect(userWithUserRole.getByLabel('Include PR runs')).toBeVisible();
    await expect(
      userWithUserRole.getByRole('button', { name: 'Apply' })
    ).toBeVisible();

    const chartLibraryLoaded = await userWithUserRole.evaluate(
      () => typeof window.Chart !== 'undefined'
    );

    expect(chartLibraryLoaded).toBe(true);
  });

  test('it should display trend charts or an empty state', async ({
    userWithUserRole,
  }) => {
    await userWithUserRole.goto('/trends');

    const charts = userWithUserRole.locator('canvas');
    const emptyState = userWithUserRole.getByText('No trend data yet');

    await expect(charts.or(emptyState).first()).toBeVisible();
  });
});
