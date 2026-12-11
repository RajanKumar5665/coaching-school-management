import { Router } from 'express';

import * as fileController from '../controllers/file.controller.js';

const router = Router();

router.get('/:token', fileController.download);

export default router;
