const OUTCOME_RANK = {
  unexpected: 4,
  flaky: 3,
  skipped: 2,
  expected: 1,
};

/**
 * @summary Reads the run data embedded by the trends view.
 * @returns {Array<object>} The runs, or an empty array when unavailable.
 */
function readTrendData() {
  const element = document.getElementById('trends-data');

  if (!element) {
    return [];
  }

  try {
    return JSON.parse(element.textContent).runs ?? [];
  } catch {
    return [];
  }
}

/**
 * @summary Returns the colors used by the charts for the active color scheme.
 * @returns {object} The chart colors.
 */
function getChartColors() {
  const dark =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;

  return {
    expected: '#2da44e',
    unexpected: '#cf222e',
    flaky: '#bf8700',
    skipped: '#8c959f',
    line: dark ? '#58a6ff' : '#0969da',
    grid: dark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(0, 0, 0, 0.1)',
    text: dark ? '#e6edf3' : '#24292f',
  };
}

/**
 * @summary Formats a run publish time for a chart axis.
 * @param {number} date The publish time in epoch milliseconds.
 * @returns {string} The short local date and time.
 */
function formatRunLabel(date) {
  const value = new Date(date);

  return `${value.toLocaleDateString()} ${value.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  })}`;
}

/**
 * @summary Describes a run for a tooltip title.
 * @param {object} run The run.
 * @returns {string} The tooltip title.
 */
function formatRunTooltip(run) {
  const number = run.runNumber ? `#${run.runNumber}` : 'Unknown run';
  const attempt =
    run.runAttempt && run.runAttempt !== '1' ? `.${run.runAttempt}` : '';
  const pr = run.pr ? ` · ${run.pr}` : '';

  return `${number}${attempt} · ${run.environment ?? 'Unknown env'}${pr}`;
}

/**
 * @summary Opens the report for a clicked chart point in a new tab.
 * @param {Array<object>} runs The runs backing the chart.
 * @param {object} chart The Chart.js chart.
 * @param {Event} event The chart click event.
 * @returns {void}
 */
function openRunFromChart(runs, chart, event) {
  const points = chart.getElementsAtEventForMode(
    event,
    'nearest',
    { intersect: true },
    true
  );

  if (points.length === 0) {
    return;
  }

  const run = runs[points[0].index];

  if (run?.path) {
    window.open(
      `/reports/${encodeURIComponent(run.path)}/`,
      '_blank',
      'noopener'
    );
  }
}

/**
 * @summary Creates the pass rate chart.
 * @param {Array<object>} runs The runs to chart.
 * @param {object} colors The chart colors.
 * @returns {object|null} The chart, or null when Chart.js is unavailable.
 */
function createPassRateChart(runs, colors) {
  const canvas = document.getElementById('passRateChart');

  if (!canvas) {
    return null;
  }

  return new window.Chart(canvas, {
    type: 'line',
    data: {
      labels: runs.map(run => formatRunLabel(run.date)),
      datasets: [
        {
          label: 'Pass rate',
          data: runs.map(run => run.passRate),
          borderColor: colors.line,
          backgroundColor: colors.line,
          spanGaps: true,
          tension: 0.25,
          pointRadius: 2.5,
          pointHoverRadius: 5,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'nearest', intersect: false },
      scales: {
        y: {
          min: 0,
          max: 100,
          grid: { color: colors.grid },
          ticks: { callback: value => `${value}%` },
        },
        x: {
          grid: { display: false },
          ticks: { autoSkip: true, maxRotation: 0 },
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: items => formatRunTooltip(runs[items[0].dataIndex]),
            label: item => `Pass rate: ${item.parsed.y ?? '—'}%`,
            afterLabel: item => {
              const counts = runs[item.dataIndex].counts;

              return `${counts.expected} passed · ${counts.unexpected} failed · ${counts.flaky} flaky`;
            },
          },
        },
      },
      onClick: (event, elements, chart) => openRunFromChart(runs, chart, event),
    },
  });
}

/**
 * @summary Creates the stacked outcome chart.
 * @param {Array<object>} runs The runs to chart.
 * @param {object} colors The chart colors.
 * @returns {object|null} The chart, or null when Chart.js is unavailable.
 */
function createOutcomeChart(runs, colors) {
  const canvas = document.getElementById('outcomeChart');

  if (!canvas) {
    return null;
  }

  /**
   * @summary Builds a stacked dataset for one outcome.
   * @param {string} label The dataset label.
   * @param {string} key The count key.
   * @param {string} color The bar color.
   * @returns {object} The dataset.
   */
  function dataset(label, key, color) {
    return {
      label,
      data: runs.map(run => run.counts[key]),
      backgroundColor: color,
      stack: 'outcomes',
    };
  }

  return new window.Chart(canvas, {
    type: 'bar',
    data: {
      labels: runs.map(run => formatRunLabel(run.date)),
      datasets: [
        dataset('Passed', 'expected', colors.expected),
        dataset('Failed', 'unexpected', colors.unexpected),
        dataset('Flaky', 'flaky', colors.flaky),
        dataset('Skipped', 'skipped', colors.skipped),
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: {
          stacked: true,
          grid: { display: false },
          ticks: { autoSkip: true, maxRotation: 0 },
        },
        y: { stacked: true, beginAtZero: true, grid: { color: colors.grid } },
      },
      plugins: {
        tooltip: {
          callbacks: {
            title: items => formatRunTooltip(runs[items[0].dataIndex]),
          },
        },
      },
      onClick: (event, elements, chart) => openRunFromChart(runs, chart, event),
    },
  });
}

/**
 * @summary Creates the run duration chart.
 * @param {Array<object>} runs The runs to chart.
 * @param {object} colors The chart colors.
 * @returns {object|null} The chart, or null when Chart.js is unavailable.
 */
function createDurationChart(runs, colors) {
  const canvas = document.getElementById('durationChart');

  if (!canvas) {
    return null;
  }

  return new window.Chart(canvas, {
    type: 'line',
    data: {
      labels: runs.map(run => formatRunLabel(run.date)),
      datasets: [
        {
          label: 'Duration',
          data: runs.map(run => run.durationMinutes),
          borderColor: colors.flaky,
          backgroundColor: colors.flaky,
          spanGaps: true,
          tension: 0.25,
          pointRadius: 2.5,
          pointHoverRadius: 5,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'nearest', intersect: false },
      scales: {
        y: {
          beginAtZero: true,
          grid: { color: colors.grid },
          ticks: { callback: value => `${value} min` },
        },
        x: {
          grid: { display: false },
          ticks: { autoSkip: true, maxRotation: 0 },
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: items => formatRunTooltip(runs[items[0].dataIndex]),
            label: item => `Duration: ${item.parsed.y ?? '—'} min`,
          },
        },
      },
      onClick: (event, elements, chart) => openRunFromChart(runs, chart, event),
    },
  });
}

/**
 * @summary Renders the trend charts.
 * @returns {Array<object>} The created charts.
 */
function renderCharts() {
  const canvas = document.getElementById('passRateChart');

  if (!canvas) {
    return [];
  }

  if (typeof window.Chart === 'undefined') {
    const container = canvas.parentElement;

    if (container) {
      container.textContent = 'Charts require JavaScript to render.';
    }

    return [];
  }

  const runs = readTrendData();

  if (runs.length === 0) {
    return [];
  }

  const colors = getChartColors();
  window.Chart.defaults.color = colors.text;
  window.Chart.defaults.borderColor = colors.grid;
  window.Chart.defaults.font.family = getComputedStyle(
    document.body
  ).fontFamily;

  return [
    createPassRateChart(runs, colors),
    createOutcomeChart(runs, colors),
    createDurationChart(runs, colors),
  ].filter(Boolean);
}

/**
 * @summary Converts server rendered UTC dates to local time.
 * @returns {void}
 */
function convertDatesFromUtcToLocal() {
  const dates = [...document.querySelectorAll('[data-date-in-ms]')];

  for (const date of dates) {
    const dateInMs = parseInt(date.dataset.dateInMs, 10);

    if (Number.isNaN(dateInMs) === false) {
      date.textContent = new Date(dateInMs).toLocaleString();
    }
  }
}

/**
 * @summary Sets up client-side filtering and sorting for the test table.
 * @returns {void}
 */
export function setupTestTable() {
  const tbody = document.getElementById('trendTestRows');
  const search = document.getElementById('testSearch');
  const outcome = document.getElementById('testOutcome');
  const count = document.getElementById('visibleTestCount');

  if (!tbody) {
    return;
  }

  const table = tbody.closest('table');

  if (!table) {
    return;
  }

  const rows = [...tbody.querySelectorAll('tr')];

  rows.forEach((row, index) => {
    row.dataset.index = String(index);
  });

  const sortGetters = {
    title: row => row.dataset.title ?? '',
    project: row => row.dataset.project ?? '',
    runs: row => Number(row.dataset.runs),
    passRate: row => Number(row.dataset.passRate),
    failed: row => Number(row.dataset.failed),
    flaky: row => Number(row.dataset.flaky),
    streak: row => Number(row.dataset.streak),
    lastOutcome: row => OUTCOME_RANK[row.dataset.lastOutcome] ?? 0,
    lastDate: row => Number(row.dataset.lastDate),
  };

  const state = { key: null, direction: 1 };

  /**
   * @summary Applies the search and outcome filters to the test rows.
   * @returns {void}
   */
  function applyFilters() {
    const term = search ? search.value.trim().toLowerCase() : '';
    const selectedOutcome = outcome ? outcome.value : 'all';
    let visible = 0;

    for (const row of rows) {
      const matchesTerm =
        term === '' || (row.dataset.search ?? '').includes(term);
      const matchesOutcome =
        selectedOutcome === 'all' || row.dataset.outcome === selectedOutcome;
      const show = matchesTerm && matchesOutcome;

      row.classList.toggle('hidden', show === false);

      if (show) {
        visible++;
      }
    }

    if (count) {
      count.textContent =
        visible === rows.length
          ? `${visible} test${visible === 1 ? '' : 's'}`
          : `${visible} of ${rows.length} tests`;
    }
  }

  /**
   * @summary Sorts the test rows by the requested column.
   * @param {string} key The sort key.
   * @returns {void}
   */
  function sortRows(key) {
    const getter = sortGetters[key];

    if (!getter) {
      return;
    }

    if (state.key === key) {
      state.direction *= -1;
    } else {
      state.key = key;
      state.direction = 1;
    }

    const sorted = [...rows].sort((left, right) => {
      const leftValue = getter(left);
      const rightValue = getter(right);
      const comparison =
        typeof leftValue === 'string'
          ? leftValue.localeCompare(rightValue)
          : leftValue - rightValue;

      return comparison === 0
        ? Number(left.dataset.index) - Number(right.dataset.index)
        : comparison * state.direction;
    });

    for (const row of sorted) {
      tbody.append(row);
    }

    const buttons = table.querySelectorAll('thead button[data-sort]');

    for (const button of buttons) {
      const header = button.closest('th');
      const active = button.dataset.sort === key;

      header.setAttribute(
        'aria-sort',
        active ? (state.direction === 1 ? 'ascending' : 'descending') : 'none'
      );
      button.classList.toggle('sorted', active);

      if (active) {
        button.dataset.direction =
          state.direction === 1 ? 'ascending' : 'descending';
      } else {
        delete button.dataset.direction;
      }
    }
  }

  search?.addEventListener('input', applyFilters);
  outcome?.addEventListener('change', applyFilters);

  for (const button of table.querySelectorAll('thead button[data-sort]')) {
    button.addEventListener('click', () => sortRows(button.dataset.sort));
  }

  applyFilters();
}

document.addEventListener('DOMContentLoaded', () => {
  convertDatesFromUtcToLocal();
  renderCharts();
  setupTestTable();
});
