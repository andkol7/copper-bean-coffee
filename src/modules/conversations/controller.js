import { BaseController } from '../../lib/BaseController.js';
import { Conversation } from './model.js';

// Standard handlers; one conversation is found for the caller: staff any, a customer their own.
class ConversationsController extends BaseController {
  async findRecord(req) {
    return Conversation.findFor(req.params.id, req.user);
  }
}

export const conversations = new ConversationsController(Conversation);
