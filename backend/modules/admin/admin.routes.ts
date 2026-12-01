import { Router } from 'express';
import { authenticate } from '../../middleware/auth.middleware';
import { requireAdmin } from '../../middleware/admin.middleware';
import { userRateLimit } from '../../middleware/userRateLimit.middleware';
import {
  adminStatsHandler,
  analyticsHandler,
  auditLogsHandler,
  banUserHandler,
  broadcastMessageHandler,
  deleteFileHandler,
  deleteMessageHandler,
  deleteUserHandler,
  exportChannelsHandler,
  exportUsersHandler,
  forceResetPasswordHandler,
  listFilesHandler,
  searchMessagesHandler,
  toggleUserRoleHandler,
  updateUserStatusHandler,
} from './admin.controller';
import userProvisioningRoutes from './userProvisioning.routes';

// The old hardcoded-credential POST /login here has been removed — admin
// panel access now goes through the standard /api/auth/login, whose JWT
// carries the user's real `role`. Every route below is admin-only.
const router = Router();
const adminSearchLimiter = userRateLimit(30, 60_000, 'Too many searches. Please slow down.');

router.use(authenticate, requireAdmin);

// P2: platform user provisioning (create/search/details/profile/password).
// Mounted after the admin gate above, so it inherits it unchanged.
router.use(userProvisioningRoutes);

router.get('/stats', adminStatsHandler);
router.get('/analytics', analyticsHandler);
router.get('/audit-logs', auditLogsHandler);
router.get('/export/users', exportUsersHandler);
router.get('/export/channels', exportChannelsHandler);
// Scans every non-DM message on the platform: rate-limited per admin like the members' search.
router.get('/messages/search', adminSearchLimiter, searchMessagesHandler);
router.delete('/messages/:id', deleteMessageHandler);
router.get('/files', listFilesHandler);
router.delete('/files/:publicId', deleteFileHandler);
router.post('/users/:id/ban', banUserHandler);
router.patch('/users/:id/status', updateUserStatusHandler);
router.patch('/users/:id/role', toggleUserRoleHandler);
router.post('/users/:id/force-reset', forceResetPasswordHandler);
router.delete('/users/:id', deleteUserHandler);
router.post('/broadcast', broadcastMessageHandler);

export default router;
