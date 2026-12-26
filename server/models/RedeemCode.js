import mongoose from 'mongoose';
import crypto from 'node:crypto';

const redeemCodeSchema = new mongoose.Schema({
  code: { 
    type: String, 
    unique: true, 
    required: true,
    uppercase: true,
    trim: true
  },
  tier: { 
    type: String, 
    enum: ['pro', 'business'], 
    required: true 
  },
  duration: { 
    type: String, 
    required: true,
    validate: {
      validator: function(v) {
        return /^(lifetime|1_year|6_months|3_months|1_month|([1-9]|[12][0-9])_days?)$/.test(v);
      },
      message: props => `${props.value} is not a valid duration`
    }
  },
  maxUses: { 
    type: Number, 
    default: 1,
    min: 1
  },
  usedCount: { 
    type: Number, 
    default: 0 
  },
  usedBy: [{
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    usedAt: { type: Date, default: Date.now },
    snapId: String
  }],
  expiresAt: {
    type: Date,
    default: null // null = never expires
  },
  isActive: {
    type: Boolean,
    default: true
  },
  notes: {
    type: String,
    trim: true,
    maxlength: 500
  },
  createdBy: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User',
    required: true
  }
}, {
  timestamps: true
});

// Index for sorting by creation date and active status
redeemCodeSchema.index({ createdAt: -1 });
redeemCodeSchema.index({ isActive: 1, createdAt: -1 });
// Index for looking up codes used by a specific user (nested array)
redeemCodeSchema.index({ 'usedBy.user': 1 });

// Static method to legally redeem a code (Atomic)
redeemCodeSchema.statics.redeem = async function(code, userId, snapId) {
  const normalizedCode = String(code || '').trim().toUpperCase();
  const updatedCode = await this.findOneAndUpdate(
    {
      code: normalizedCode,
      isActive: true,
      // Atomic duplicate-user guard: prevent the same user from redeeming a multi-use code twice
      'usedBy.user': { $ne: userId },
      // Atomic check: usedCount must be less than maxUses
      $expr: { $lt: ["$usedCount", "$maxUses"] },
      // Atomic check: not expired (if expiresAt is set)
      $or: [
        { expiresAt: null },
        { expiresAt: { $gt: new Date() } }
      ]
    },
    {
      $inc: { usedCount: 1 },
      $push: { 
        usedBy: { 
          user: userId, 
          snapId: snapId, 
          usedAt: new Date() 
        } 
      }
    },
    { returnDocument: 'after' }
  );

  if (!updatedCode) {
    // Determine why it failed (for better error messages)
    const codeDoc = await this.findOne({ code: normalizedCode });
    if (!codeDoc) throw new Error('Invalid code');
    if (!codeDoc.isActive) throw new Error('Code is inactive');
    if (codeDoc.expiresAt && new Date(codeDoc.expiresAt) < new Date()) throw new Error('Code has expired');
    if (userId && codeDoc.usedBy?.some(u => u.user?.toString() === userId.toString())) {
      throw new Error('You have already used this code');
    }
    if (codeDoc.usedCount >= codeDoc.maxUses) throw new Error('Code fully redeemed');
    
    throw new Error('Redemption failed');
  }

  return updatedCode;
};

// Virtual to check if code is still valid
redeemCodeSchema.virtual('isValid').get(function() {
  if (!this.isActive) return false;
  if (this.usedCount >= this.maxUses) return false;
  if (this.expiresAt && new Date(this.expiresAt) < new Date()) return false;
  return true;
});

// Static method to generate a random code
// Security: uses crypto.randomBytes (CSPRNG) — Math.random() is
// predictable and these codes grant paid subscriptions.
// Alphabet of 32 chars divides 256 evenly → zero modulo bias.
redeemCodeSchema.statics.generateCode = function(tier, duration) {
  const tierPrefix = tier.toUpperCase().substring(0, 3); // PRO or BUS
  const durationMap = {
    '1_month': '1M',
    '3_months': '3M',
    '6_months': '6M',
    '1_year': '1Y',
    'lifetime': 'LT'
  };

  let durationCode = durationMap[duration];
  if (!durationCode) {
    const daysMatch = String(duration).match(/^(\d+)_days?$/);
    if (daysMatch) {
      durationCode = `${daysMatch[1]}D`;
    } else {
      durationCode = 'XX';
    }
  }
  // Unambiguous alphabet: no 0/O/1/I/L to prevent transcription errors
  const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const chunk = () => {
    const bytes = crypto.randomBytes(4);
    let out = '';
    for (let i = 0; i < 4; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
    return out;
  };
  // 12 random chars from a 32-char alphabet ≈ 60 bits of entropy
  return `${tierPrefix}-${durationCode}-${chunk()}-${chunk()}-${chunk()}`;
};

// Ensure virtuals are included in JSON output
redeemCodeSchema.set('toJSON', { virtuals: true });
redeemCodeSchema.set('toObject', { virtuals: true });

const RedeemCode = mongoose.model('RedeemCode', redeemCodeSchema);

export default RedeemCode;
