import ejs from 'ejs';
import express from 'express';
import fs from 'fs';
import { JSDOM } from 'jsdom';
import path from 'path';

const REPORT_ENTRIES = new Set(['index.html', 'perf-report.html']);
const PERF_REPORT_FILE = 'perf-report.html';

/**
 * @summary Resolves a report request path and ensures it stays inside the reports directory.
 * @param {string} reqPath The Express request path.
 * @param {string} [reportsRoot] The absolute path to the reports directory.
 * @returns {string|null} The resolved path, or null when it escapes the reports directory.
 */
export function resolveReportPath(
  reqPath,
  reportsRoot = path.resolve(process.cwd(), 'reports')
) {
  // reqPath always starts with "/" so prefixing it with "." keeps the value relative.
  const resolved = path.resolve(process.cwd(), `.${reqPath}`);

  if (
    resolved !== reportsRoot &&
    resolved.startsWith(`${reportsRoot}${path.sep}`) === false
  ) {
    return null;
  }

  return resolved;
}

/**
 * @summary Get a report
 * @param {express.Request} req Express request object
 * @param {express.Response} res Express response object
 * @param {express.NextFunction} next Express next middleware function
 * @returns {void}
 */
export async function getReport(req, res, next) {
  try {
    const reportFilePath = resolveReportPath(req.path);

    if (reportFilePath === null) {
      return next();
    }

    const paths = req.path.split('/');

    // If the path is /reports/:reportName, redirect to /reports/:reportName/
    // this is so the relative paths in the playwright report work properly
    if (paths.length === 3) {
      return res.redirect(`${req.path}/`);
    }

    // if the path is not a file in the reports directory
    // call next middleware function
    if (fs.existsSync(reportFilePath) === false) {
      return next();
    }

    // Only the report entry documents get the shared header/CSRF injection.
    // All other assets (including perf-summary.json) are served as plain files.
    const isDirectory = paths[paths.length - 1] === '';
    const entryFile = isDirectory
      ? 'index.html'
      : paths.length === 4 && REPORT_ENTRIES.has(paths[3])
        ? paths[3]
        : null;

    if (entryFile !== null) {
      const reportDir = isDirectory
        ? reportFilePath
        : path.dirname(reportFilePath);
      const modifiedReport = await modifyReport(reportDir, req, entryFile);
      return res.send(modifiedReport);
    }

    return res.sendFile(reportFilePath);
  } catch (error) {
    next(error);
  }
}

/**
 * @summary Builds the links shown in a report's header so users can move between reports.
 * @param {string} reportDir The report directory.
 * @param {string} fileName The entry file being served.
 * @returns {{playwright?: string, performance?: string}} The links to render.
 */
function getReportLinks(reportDir, fileName) {
  if (fileName === PERF_REPORT_FILE) {
    return { playwright: 'index.html' };
  }

  if (fs.existsSync(path.join(reportDir, PERF_REPORT_FILE))) {
    return { performance: PERF_REPORT_FILE };
  }

  return {};
}

/**
 * @summary Modifies the report view
 * @param {string} reportDir The report directory
 * @param {express.Request} req The express request object
 * @param {string} [fileName] The report entry file to serve
 * @returns {Promise<string>} The modified report view
 */
async function modifyReport(reportDir, req, fileName = 'index.html') {
  const reportFilePath = path.join(reportDir, fileName);
  const reportFile = fs.readFileSync(reportFilePath, 'utf8');
  const reportDom = new JSDOM(reportFile);

  if (fileName === PERF_REPORT_FILE) {
    addPerfHeadResources(reportDom, req);
  } else {
    await addHeadPartial(reportDom);
  }

  const modifiedReport = await addHeaderPartial(
    reportDom,
    req,
    getReportLinks(reportDir, fileName)
  );
  return modifiedReport.serialize();
}

/**
 * @summary Adds only the head resources needed by the shared header to a standalone perf report.
 * @param {JSDOM} reportDom The report DOM
 * @param {express.Request} req The express request object
 * @returns {void}
 */
function addPerfHeadResources(reportDom, req) {
  const dom = reportDom.window.document;
  const head = dom.querySelector('head');

  // The generated perf report owns its layout and dark theme through inline
  // CSS. Avoid pulling in the Playwright/vendor CSS so those styles continue to
  // control the page; only add what the shared header actually needs.
  dom.querySelector('meta[name="csrf-token"]')?.remove();

  if (dom.querySelector('meta[name="viewport"]') === null) {
    const viewport = dom.createElement('meta');
    viewport.setAttribute('name', 'viewport');
    viewport.setAttribute('content', 'width=device-width, initial-scale=1.0');
    head.append(viewport);
  }

  const csrfTokenMeta = dom.createElement('meta');
  csrfTokenMeta.setAttribute('name', 'csrf-token');
  csrfTokenMeta.setAttribute('content', req.session.csrfToken ?? '');
  head.append(csrfTokenMeta);

  const stylesheet = dom.createElement('link');
  stylesheet.setAttribute('rel', 'stylesheet');
  stylesheet.setAttribute('href', '/css/report-header.css');
  head.append(stylesheet);

  const script = dom.createElement('script');
  script.setAttribute('src', '/js/nav.js');
  script.setAttribute('defer', '');
  script.setAttribute('type', 'module');
  head.append(script);
}

/**
 * @summary Adds the head partial to the report view
 * @param {JSDOM} reportDom The report DOM
 * @returns {Promise<JSDOM>} The report DOM with the head partial added
 */
async function addHeadPartial(reportDom) {
  const headPath = path.join(process.cwd(), 'views', 'partials', '_head.ejs');
  const headContent = await ejs.renderFile(headPath);
  const dom = reportDom.window.document;
  const head = dom.querySelector('head');
  const partialHead = new JSDOM(headContent).window.document.querySelector(
    'head'
  );

  // Generated reports already have their own title. A second title can cause
  // browsers to show the wrong label in tabs and bookmarks.
  if (dom.querySelector('title') !== null) {
    partialHead.querySelector('title')?.remove();
  }

  head.prepend(partialHead);
  return reportDom;
}

/**
 * @summary Adds the header partial to the report view
 * @param {JSDOM} reportDom The report DOM
 * @param {express.Request} req The express request object
 * @param {{playwright?: string, performance?: string}} [reportLinks] Links to other report entry files
 * @returns {Promise<JSDOM>} The report DOM with the header partial added
 */
async function addHeaderPartial(reportDom, req, reportLinks = {}) {
  const headerPath = path.join(
    process.cwd(),
    'views',
    'partials',
    '_header.ejs'
  );

  const headerContent = await ejs.renderFile(headerPath, {
    user: req.user,
    reportLinks,
  });
  const headerDom = new JSDOM(headerContent);
  const dom = reportDom.window.document;

  dom
    .querySelector('body')
    .prepend(headerDom.window.document.querySelector('header'));

  let csrfTokenMeta = dom.querySelector('meta[name="csrf-token"]');

  if (csrfTokenMeta === null) {
    csrfTokenMeta = dom.createElement('meta');
    csrfTokenMeta.setAttribute('name', 'csrf-token');
    dom.querySelector('head').append(csrfTokenMeta);
  }

  csrfTokenMeta.setAttribute('content', req.session.csrfToken ?? '');

  return reportDom;
}
