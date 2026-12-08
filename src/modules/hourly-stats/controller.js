import { BaseController } from '../../lib/BaseController.js';
import { HourlyStat } from './model.js';

// GET /api/v1/reports/sales: not a list of records but a report built from them, so its own handler.
class ReportsController extends BaseController {
  async sales(req, res) {
    res.json(await HourlyStat.report(req.valid.query));
  }
}

export const reports = new ReportsController(HourlyStat);
