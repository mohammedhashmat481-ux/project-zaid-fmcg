import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';

interface DecodedToken {
  id: string;
  email: string;
  roleId: string;
  organizationId: string;
}

export const authenticate = (req: Request, res: Response, next: NextFunction): void => {
  try {
    let token = '';

    // Check auth header
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    }

    // Check cookies if not in header
    if (!token && req.headers.cookie) {
      const cookies = Object.fromEntries(
        req.headers.cookie.split('; ').map((c) => {
          const parts = c.split('=');
          return [parts[0], parts.slice(1).join('=')];
        })
      );
      token = cookies.token;
    }

    if (!token) {
      res.status(401).json({ error: 'Authentication required. No token provided.' });
      return;
    }

    const JWT_SECRET = process.env.JWT_SECRET;
    if (!JWT_SECRET) {
      res.status(500).json({ error: 'Server authentication configuration error.' });
      return;
    }
    const decoded = jwt.verify(token, JWT_SECRET) as DecodedToken & {
      faceAuth?: boolean;
      onboarding?: boolean;
      mfa?: boolean;
    };

    // Reject incomplete or step-up temporary tokens (face MFA, onboarding, 2FA) on normal authenticated routes
    if (!decoded || !decoded.id || !decoded.organizationId || decoded.faceAuth || decoded.onboarding || decoded.mfa) {
      res.status(401).json({ error: 'Invalid or incomplete authentication token.' });
      return;
    }

    req.user = decoded;
    
    // Also enforce that the user's tenant matches the request tenant context if specified
    if (req.organizationId && req.organizationId.toString() !== decoded.organizationId) {
      res.status(403).json({ error: 'Cross-tenant access forbidden. Access denied.' });
      return;
    }

    // Automatically bind organizationId from user if not resolved yet
    if (!req.organizationId) {
      req.organizationId = decoded.organizationId;
    }

    next();
  } catch (error) {
    res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }
};
