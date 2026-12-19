import { BaseController } from '../../lib/BaseController.js';
import { Conversation } from './index.js';

// Standard list; one conversation is found for the caller (staff any, a customer their own) and
// shown with who is in it, like the list (Conversation.describe).
class ConversationsController extends BaseController {
  async findRecord(req) {
    return Conversation.findVisibleTo(req.params.id, req.user);
  }

  async get(req, res) {
    res.json(await Conversation.describe(await this.findRecord(req)));
  }

  async update(req, res) {
    const record = await this.findRecord(req);
    res.json(await Conversation.describe(await record.update(req.valid.body, { actor: req.user })));
  }
}

export const conversations = new ConversationsController(Conversation);
