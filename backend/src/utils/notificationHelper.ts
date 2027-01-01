import Notification from '../models/Notification';
import User from '../models/User';
import { PgObjectId } from '../models/PgModel';

interface CreateNotificationParams {
  organizationId: any;
  recipient: string | any; // User ID, email, or Full Name
  title: string;
  message: string;
  type?: 'info' | 'success' | 'warning' | 'error';
  link?: string;
  branchId?: string | null;
  allowCrossBranch?: boolean;
}

/**
 * Creates a branch-aware notification for a recipient identified by User ID, Email, or Full Name.
 * - Prevents cross-branch recipient collisions (e.g., two branches with users sharing a first name).
 * - Stamps branchId on every created Notification so cross-branch notification leakage cannot occur.
 * - Always permits notifying the organization's designated MAIN_ADMIN regardless of branch.
 */
export const createNotification = async ({
  organizationId,
  recipient,
  title,
  message,
  type = 'info',
  link,
  branchId = null,
  allowCrossBranch = false
}: CreateNotificationParams) => {
  try {
    if (!recipient || !organizationId) return null;

    let targetUser: any = null;
    const expectedBranchId = branchId ? String(branchId) : null;

    if (PgObjectId.isValid(String(recipient))) {
      const existingUser = await User.findOne({
        _id: String(recipient),
        organizationId
      })
        .select('_id branchId branchRole isActive')
        .lean();
      if (existingUser && existingUser.isActive !== false) {
        targetUser = existingUser;
      }
    }

    if (!targetUser) {
      // Look up user by full name or email within the organization (preferring matching branch if specified)
      const searchStr = String(recipient).trim().toLowerCase();
      const parts = searchStr.split(/\s+/);
      const identityOr = [
        { email: searchStr },
        { firstName: new RegExp(`^${searchStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        { lastName: new RegExp(`^${searchStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        ...(parts.length > 1
          ? [
              {
                $and: [
                  { firstName: new RegExp(`^${parts[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
                  { lastName: new RegExp(`^${parts.slice(1).join(' ').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }
                ]
              }
            ]
          : [])
      ];

      if (expectedBranchId && !allowCrossBranch) {
        // First match strictly inside the same branch, or fall back to designated MAIN_ADMIN only
        targetUser =
          (await User.findOne({
            organizationId,
            branchId: expectedBranchId,
            isActive: { $ne: false },
            $or: identityOr
          })
            .select('_id branchId branchRole isActive')
            .lean()) ||
          (await User.findOne({
            organizationId,
            branchRole: 'MAIN_ADMIN',
            isActive: { $ne: false },
            $or: identityOr
          })
            .select('_id branchId branchRole isActive')
            .lean());
      } else {
        targetUser = await User.findOne({
          organizationId,
          isActive: { $ne: false },
          $or: identityOr
        })
          .select('_id branchId branchRole isActive')
          .lean();
      }
    }

    if (!targetUser) {
      return null;
    }

    const targetUserBranchId = targetUser.branchId ? String(targetUser.branchId) : null;
    const targetIsMainAdmin = String(targetUser.branchRole || '').toUpperCase() === 'MAIN_ADMIN';

    // Prevent leaking a branch-owned event notification to a non-Main-Admin user in a different branch
    if (
      expectedBranchId &&
      !allowCrossBranch &&
      !targetIsMainAdmin &&
      targetUserBranchId &&
      targetUserBranchId !== expectedBranchId
    ) {
      return null;
    }

    const resolvedBranchId = expectedBranchId || targetUserBranchId || null;

    const notification = await Notification.create({
      organizationId,
      branchId: resolvedBranchId,
      userId: String(targetUser._id || targetUser.id),
      title,
      message,
      type,
      isRead: false,
      link
    });

    return notification;
  } catch (error) {
    console.error('Failed to create notification:', error);
    return null;
  }
};
