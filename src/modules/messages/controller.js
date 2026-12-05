import { BaseController } from '../../lib/BaseController.js';
import { Message } from './index.js';

// Standard list and create: who may read and write what is decided in the model by the actor.
export const messages = new BaseController(Message);
