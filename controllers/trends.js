import express from 'express';
import { reportsService } from '../services/reports.js';
import { parseTrendFilters, trendsService } from '../services/trends.js';

/**
 * @summary Gets the trends view.
 * @param {express.Request} req The request object
 * @param {express.Response} res The response object
 * @param {express.NextFunction} next The next middleware function
 * @returns {Promise<void>} A promise that settles when the response is sent
 */
export async function getTrendsView(req, res, next) {
  try {
    const filters = parseTrendFilters(req.query);
    const trends = await trendsService.getTrends(
      reportsService.getReports(),
      filters
    );

    res.render('pages/trends', {
      title: 'QA Playwright Trends',
      styles: ['trends'],
      scripts: ['trends'],
      classicScripts: ['vendor/chart.umd'],
      ...trends,
    });
  } catch (error) {
    next(error);
  }
}
