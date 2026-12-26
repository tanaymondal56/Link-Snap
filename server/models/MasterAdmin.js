import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

const masterAdminSchema = new mongoose.Schema({
  email: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true,
  },
  username: {
    type: String,
    required: true,
    trim: true,
    lowercase: true,
  },
  password: {
    type: String,
    required: true,
    minlength: 8,
  },
  firstName: {
    type: String,
    trim: true,
    maxlength: 50,
  },
  lastName: {
    type: String,
    trim: true,
    maxlength: 50,
  },
  avatar: {
    type: String, // Optional URL for avatar
    trim: true,
  },
  role: {
    type: String,
    default: 'master_admin',
    immutable: true, // Cannot be changed via API
  },
  isActive: {
    type: Boolean,
    default: true,
  },
  isVerified: {
    type: Boolean,
    default: true, // Always verified
  },
  lastLoginAt: {
    type: Date,
  },
}, {
  timestamps: true,
});

// Virtual for full name (Frontend compatibility)
masterAdminSchema.virtual('fullName').get(function () {
  if (this.firstName && this.lastName) {
    return `${this.firstName} ${this.lastName}`;
  }
  return this.firstName || this.lastName || '';
});

// Encrypt password using bcrypt (Mongoose 9 async middleware — no next() callback)
masterAdminSchema.pre('save', async function () {
  if (!this.isModified('password')) {
    return;
  }

  try {
    const salt = await bcrypt.genSalt(12);
    this.password = await bcrypt.hash(this.password, salt);
  } catch (error) {
    throw new Error('Password encryption failed: ' + error.message, { cause: error });
  }
});

// Match password (Frontend compatibility)
masterAdminSchema.methods.matchPassword = async function (enteredPassword) {
  return await bcrypt.compare(enteredPassword, this.password);
};

const MasterAdmin = mongoose.model('MasterAdmin', masterAdminSchema);

export default MasterAdmin;
