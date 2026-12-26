import mongoose from 'mongoose';

const sessionSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  tokenHash: {
    type: String,
    required: true,
    unique: true
  },
  previousTokenHash: {
    type: String,
    default: null
  },
  previousTokenValidUntil: {
    type: Date,
    default: null
  },
  deviceInfo: {
    browser: { type: String, default: 'Unknown' },
    browserVersion: { type: String, default: '' },
    os: { type: String, default: 'Unknown' },
    osVersion: { type: String, default: '' },
    device: { 
      type: String, 
      enum: ['Desktop', 'Mobile', 'Tablet', 'Unknown'], 
      default: 'Unknown' 
    },
    deviceModel: { type: String, default: '' },
    deviceVendor: { type: String, default: '' },
    cpuArch: { type: String, default: '' },
    isMobile: { type: Boolean, default: false }
  },
  ipAddress: {
    type: String,
    required: true
  },
  location: {
    city: { type: String, default: '' },
    region: { type: String, default: '' },
    country: { type: String, default: '' },
    countryCode: { type: String, default: '' },
    timezone: { type: String, default: '' }
  },
  userAgent: {
    type: String,
    maxlength: 500,
    default: ''
  },
  customName: {
    type: String,
    maxlength: 50,
    default: ''
  },
  isTrusted: {
    type: Boolean,
    default: false
  },
  dbscPublicKeyJwk: {
    type: mongoose.Schema.Types.Mixed,
    default: null
  },
  dbscSessionId: {
    type: String,
    sparse: true,
    index: true  // Required for DBSC lookups — prevents full collection scans
  },
  // Stores the one-time challenge nonce issued during DBSC refresh.
  // Verified on proof submission to prevent replay attacks.
  dbscChallenge: {
    type: String,
    default: null
  },
  // Set to true after a device key has been successfully registered via DBSC.
  // Only when this is true does authMiddleware enforce hardware binding.
  dbscEnforced: {
    type: Boolean,
    default: false
  },
  dbscLastVerifiedAt: {
    type: Date,
    default: Date.now
  },
  lastActiveAt: {
    type: Date,
    default: Date.now
  },
  expiresAt: {
    type: Date,
    required: true
  }
}, {
  timestamps: true
});

// TTL Index - Auto-delete expired sessions
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// Compound index for user queries & LRU session eviction
sessionSchema.index({ userId: 1, createdAt: -1 });
sessionSchema.index({ userId: 1, lastActiveAt: 1 });

// Grace-window lookups: validateSession queries by previousTokenHash on
// every refresh issued within the 30s rotation grace period — without this
// partial index those lookups are full collection scans.
// Note: MongoDB forbids combining sparse:true with partialFilterExpression (error code 67).
sessionSchema.index(
  { previousTokenHash: 1 },
  { partialFilterExpression: { previousTokenHash: { $type: 'string' } } }
);

// Note: Use hashToken from sessionHelper.js for token operations
// Static method to find session by raw token (requires passing tokenHash)
sessionSchema.statics.findByTokenHash = async function(tokenHash) {
  return this.findOne({ tokenHash });
};

// Static method to get all sessions for a user
sessionSchema.statics.getUserSessions = async function(userId) {
  return this.find({ userId }).sort({ createdAt: -1 });
};

// Static method to terminate session by ID
sessionSchema.statics.terminateById = async function(sessionId, userId) {
  const session = await this.findOne({ _id: sessionId, userId });
  if (!session) {
    throw new Error('Session not found');
  }
  return session.deleteOne();
};

// Static method to terminate all sessions except current
sessionSchema.statics.terminateOthers = async function(userId, currentTokenHash) {
  return this.deleteMany({ 
    userId, 
    tokenHash: { $ne: currentTokenHash },
    previousTokenHash: { $ne: currentTokenHash }
  });
};

// Static method to terminate all sessions for a user
sessionSchema.statics.terminateAll = async function(userId) {
  return this.deleteMany({ userId });
};

// Static method to count user sessions
sessionSchema.statics.countUserSessions = async function(userId) {
  return this.countDocuments({ userId });
};

// Static method to get oldest session for a user
sessionSchema.statics.getOldestSession = async function(userId) {
  return this.findOne({ userId }).sort({ createdAt: 1 });
};

const Session = mongoose.model('Session', sessionSchema);

export default Session;
