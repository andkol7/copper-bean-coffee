import { BaseController } from '../../lib/BaseController.js';
import { settings } from './model.js';

// GET and PATCH /api/v1/settings (admin). Settings are one object, not a list of records, so the
// two handlers are its own; the rules (what may be changed and how) are in the model.
class SettingsController extends BaseController {
  // Values now, defaults, what was changed, and a line about each section.
  async get(req, res) {
    res.json(settings.describe());
  }

  async update(req, res) {
    await settings.update(req.valid.body);
    res.json(settings.describe());
  }
}

export const settingsController = new SettingsController(null);
