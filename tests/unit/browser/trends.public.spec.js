import { setupTestTable } from '../../../public/js/trends.js';

const TABLE_MARKUP = `
  <table class="trend-table">
    <thead>
      <tr>
        <th scope="col"><button type="button" data-sort="title">Test</button></th>
        <th scope="col"><button type="button" data-sort="runs">Runs</button></th>
      </tr>
    </thead>
    <tbody id="trendTestRows">
      <tr data-title="beta" data-runs="2" data-search="beta chrome" data-outcome="passing">
        <td class="test-title">Beta</td>
      </tr>
      <tr data-title="alpha" data-runs="10" data-search="alpha chrome" data-outcome="flaky">
        <td class="test-title">Alpha</td>
      </tr>
      <tr data-title="gamma" data-runs="1" data-search="gamma edge" data-outcome="failing">
        <td class="test-title">Gamma</td>
      </tr>
    </tbody>
  </table>
`;

/**
 * @summary Renders the test table and wires up its behavior.
 * @returns {object} The table elements used by the tests.
 */
function renderTable() {
  document.body.innerHTML = TABLE_MARKUP;

  setupTestTable();

  return {
    table: document.querySelector('.trend-table'),
    tbody: document.getElementById('trendTestRows'),
    title: document.querySelector('button[data-sort="title"]'),
    runs: document.querySelector('button[data-sort="runs"]'),
  };
}

/**
 * @summary Reads the visible row titles in their current order.
 * @param {HTMLElement} tbody The table body.
 * @returns {Array<string>} The row titles.
 */
function rowTitles(tbody) {
  return [...tbody.querySelectorAll('tr')].map(row => row.dataset.title);
}

describe('trends test table', () => {
  test('it should not show a sort icon before a column is sorted', () => {
    const { title, runs, table } = renderTable();

    expect(title.hasAttribute('data-direction')).toBe(false);
    expect(runs.hasAttribute('data-direction')).toBe(false);
    expect(title.closest('th').getAttribute('aria-sort')).toBeNull();
    expect(runs.closest('th').getAttribute('aria-sort')).toBeNull();
    expect(table.querySelectorAll('button.sorted')).toHaveLength(0);
  });

  test('it should only show a sort icon on the column being sorted', () => {
    const { title, runs } = renderTable();

    title.click();

    expect(title.dataset.direction).toBe('ascending');
    expect(runs.hasAttribute('data-direction')).toBe(false);
    expect(title.closest('th').getAttribute('aria-sort')).toBe('ascending');
    expect(runs.closest('th').getAttribute('aria-sort')).toBe('none');
    expect(title.classList.contains('sorted')).toBe(true);
    expect(runs.classList.contains('sorted')).toBe(false);
  });

  test('it should move the sort icon when another column is selected', () => {
    const { title, runs } = renderTable();

    title.click();
    runs.click();

    expect(title.hasAttribute('data-direction')).toBe(false);
    expect(runs.dataset.direction).toBe('ascending');
    expect(title.closest('th').getAttribute('aria-sort')).toBe('none');
    expect(runs.closest('th').getAttribute('aria-sort')).toBe('ascending');
    expect(title.classList.contains('sorted')).toBe(false);
    expect(runs.classList.contains('sorted')).toBe(true);
  });

  test('it should toggle the active column between ascending and descending', () => {
    const { title, runs } = renderTable();

    runs.click();
    expect(runs.dataset.direction).toBe('ascending');
    expect(runs.closest('th').getAttribute('aria-sort')).toBe('ascending');

    runs.click();
    expect(runs.dataset.direction).toBe('descending');
    expect(runs.closest('th').getAttribute('aria-sort')).toBe('descending');
    expect(title.hasAttribute('data-direction')).toBe(false);
  });

  test('it should sort rows using the selected column', () => {
    const { title, runs, tbody } = renderTable();

    title.click();
    expect(rowTitles(tbody)).toEqual(['alpha', 'beta', 'gamma']);

    runs.click();
    expect(rowTitles(tbody)).toEqual(['gamma', 'beta', 'alpha']);

    runs.click();
    expect(rowTitles(tbody)).toEqual(['alpha', 'beta', 'gamma']);
  });
});
