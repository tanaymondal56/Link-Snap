import { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams, useParams, useNavigate, useLocation, Link } from 'react-router';
import { useAuth } from '../context/AuthContext';
import api from '../api/axios';
import { Loader2, Gift, AlertTriangle, CheckCircle, ArrowRight, X, CreditCard, Calendar, Share2 } from 'lucide-react';
import { formatDate, formatDuration } from '../utils/dateUtils';
import showToast from '../utils/toastUtils';
import { useShare } from '../hooks/useShare';
import confetti from 'canvas-confetti';

const RedeemPage = () => {
  const { share } = useShare();
  const { code: pathCode } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { user, loading, refreshUser } = useAuth();
  
  const urlCode = (pathCode || searchParams.get('code') || '').toUpperCase();
  const [code, setCode] = useState(urlCode);
  const [shouldAutoCheck, setShouldAutoCheck] = useState(!!urlCode);
  const [validationData, setValidationData] = useState(null);
  const [status, setStatus] = useState('idle'); // idle, validating, valid, invalid, redeeming, success
  const [error, setError] = useState(null);
  const lastUrlCodeRef = useRef('');
  const redirectTimerRef = useRef(null);

  // Auto-validate on load if user is logged in and code exists
  const validateCode = useCallback(async (codeToValidate) => {
    if (!codeToValidate || !codeToValidate.trim()) return;
    const cleanCode = codeToValidate.trim().toUpperCase();
    setStatus('validating');
    setError(null);
    try {
      const { data } = await api.post('/subscription/redeem/validate', { code: cleanCode });
      setValidationData(data);
      setStatus('valid');
    } catch (err) {
      console.error(err);
      setStatus('invalid');
      setError(err.response?.data?.message || 'Invalid or expired code');
      setValidationData(null);
    }
  }, []);

  const handleCopyShareLink = async (targetCode = code) => {
    const cleanCode = (targetCode || '').trim().toUpperCase();
    if (!cleanCode) return;
    const origin = window.location.origin;
    const shareUrl = `${origin}/redeem?code=${encodeURIComponent(cleanCode)}`;
    await share({
      url: shareUrl,
      title: 'Redeem Link-Snap Code',
      text: `Claim your Link-Snap subscription code: ${cleanCode}`,
    });
  };

  useEffect(() => {
    if (!urlCode) return;
    if (lastUrlCodeRef.current !== urlCode) {
      lastUrlCodeRef.current = urlCode;
      setCode(urlCode);
      if (user) {
        setShouldAutoCheck(false);
        validateCode(urlCode);
      } else {
        setShouldAutoCheck(true);
      }
    } else if (user && shouldAutoCheck && status === 'idle') {
      setShouldAutoCheck(false);
      validateCode(urlCode);
    }
  }, [urlCode, user, shouldAutoCheck, status, validateCode]);

  useEffect(() => {
    return () => {
      if (redirectTimerRef.current) {
        clearTimeout(redirectTimerRef.current);
      }
    };
  }, []);

  const handleRedeem = async () => {
    setStatus('redeeming');
    try {
      const { data } = await api.post('/subscription/redeem', { code });
      // Update validationData with success action to use in UI
      setValidationData({ ...validationData, action: data.action });
      setStatus('success');

      // Refresh auth context immediately so new tier is active across the SPA
      if (typeof refreshUser === 'function') {
        await refreshUser(true);
      }

      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        confetti({
          particleCount: 150,
          spread: 70,
          origin: { y: 0.6 },
          colors: ['#3b82f6', '#8b5cf6', '#ec4899']
        });
      }

      // Delay redirect to let user see success
      redirectTimerRef.current = setTimeout(() => {
        navigate('/dashboard/settings?tab=subscription&redeem=success');
      }, 2000);

    } catch (err) {
      setStatus('valid'); // Go back to valid state to retry or see error
      showToast.error(err.response?.data?.message || 'Redemption failed');
    }
  };

  const handleManualSubmit = (e) => {
    e.preventDefault();
    if (code.trim()) validateCode(code.trim());
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-950 flex items-center justify-center p-4 sm:p-6 md:p-8 py-12">
        <div className="w-full max-w-lg space-y-6 animate-fade-in" role="status" aria-live="polite">
          <div className="flex flex-col items-center gap-3">
            <div className="skeleton w-12 h-12 rounded-2xl bg-white/5" />
            <div className="skeleton h-8 w-64 rounded-xl bg-white/5" />
            <div className="skeleton h-4 w-52 rounded-lg bg-white/5" />
          </div>
          <div className="glass-dark rounded-3xl border border-white/10 p-6 sm:p-8 space-y-5">
            <div className="skeleton h-4 w-28 rounded bg-white/5" />
            <div className="skeleton h-12 w-full rounded-xl bg-white/5" />
            <div className="skeleton h-12 w-full rounded-xl bg-white/5" />
          </div>
          <span className="sr-only">Loading LinkSnap Redeem...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-950 flex items-center justify-center p-4 sm:p-6 md:p-8 py-12 relative">
        {/* Background Mesh */}
        <div className="absolute inset-0 z-0 overflow-hidden pointer-events-none">
            <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] rounded-full bg-blue-600/20 blur-[120px]" />
            <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] rounded-full bg-purple-600/20 blur-[120px]" />
        </div>

        <div className="relative z-10 w-full max-w-lg">
            {/* Header / Logo */}
            <div className="text-center mb-8">
                 <Link to="/" className="inline-flex items-center gap-2 mb-4 group">
                    <div className="w-10 h-10 bg-gradient-to-br from-blue-500 to-purple-600 rounded-xl flex items-center justify-center shadow-lg shadow-blue-500/20 group-hover:scale-110 transition-transform">
                        <Gift className="text-white" size={24} />
                    </div>
                    <span className="text-2xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-white to-gray-400">
                        LinkSnap Redeem
                    </span>
                </Link>
                <h1 className="text-3xl font-bold text-white mb-2">Claim Your Subscription</h1>
                <p className="text-gray-400">Enter your promo code to upgrade your account</p>
            </div>

            {/* Main Card */}
            <div className="glass-dark rounded-2xl border border-gray-800 p-1 shadow-2xl backdrop-blur-xl bg-gray-900/60">
                <div className="p-6 sm:p-8 space-y-6">
                    
                    {/* Step 1: Authentication Check */}
                    {!user ? (
                        <div className="text-center space-y-6">
                            <div className="bg-blue-500/10 border border-blue-500/20 rounded-xl p-4 text-blue-200 text-sm">
                                You need to be logged in to redeem a code.
                            </div>
                            
                            {code && (
                                <div className="flex items-center justify-center gap-2">
                                    <div className="bg-gray-800/50 rounded-lg p-3 inline-block border border-gray-700">
                                        <span className="text-gray-400 text-xs uppercase tracking-wider font-bold">Code:</span>
                                        <span className="ml-2 font-mono text-white">{code}</span>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => handleCopyShareLink(code)}
                                        className="p-3 bg-gray-800/60 hover:bg-gray-700 text-gray-300 hover:text-white rounded-lg border border-gray-700 transition-colors"
                                        title="Copy shareable redeem link"
                                    >
                                        <Share2 size={16} />
                                    </button>
                                </div>
                            )}

                            <div className="grid grid-cols-2 gap-4">
                                <Link 
                                    to={`/login?redirect=${encodeURIComponent(location.pathname + location.search)}`}
                                    className="w-full py-3 bg-blue-600 hover:bg-blue-500 text-white font-semibold rounded-xl transition-all flex items-center justify-center gap-2"
                                >
                                    Log In
                                </Link>
                                <Link 
                                    to={`/register?redirect=${encodeURIComponent(location.pathname + location.search)}`}
                                    className="w-full py-3 bg-gray-800 hover:bg-gray-700 text-white font-semibold rounded-xl transition-all border border-gray-700 flex items-center justify-center gap-2"
                                >
                                    Sign Up
                                </Link>
                            </div>
                        </div>
                    ) : (
                        // Logged In Flow
                        <div className="space-y-6">
                            
                            {/* Input Field */}
                            {status !== 'success' && status !== 'valid' && (
                                <form onSubmit={handleManualSubmit} className="space-y-4">
                                    <div className="relative">
                                        <input
                                            type="text"
                                            value={code}
                                            onChange={(e) => {
                                                setCode(e.target.value.toUpperCase());
                                                setError(null);
                                                setStatus('idle');
                                            }}
                                            placeholder="ENTER-CODE-HERE"
                                            className={`w-full bg-gray-950/50 border-2 rounded-xl px-4 py-4 text-center text-lg font-mono tracking-widest text-white uppercase placeholder-gray-600 focus:outline-none transition-colors ${
                                                error ? 'border-red-500/50 focus:border-red-500' : 'border-gray-700 focus:border-blue-500'
                                            }`}
                                            disabled={status === 'validating'}
                                        />
                                        {status === 'validating' && (
                                            <div className="absolute right-4 top-1/2 -translate-y-1/2 flex items-center pointer-events-none">
                                                <Loader2 className="animate-spin text-blue-500" size={20} />
                                            </div>
                                        )}
                                    </div>
                                    {error && (
                                        <p className="text-red-400 text-sm text-center flex items-center justify-center gap-2">
                                            <AlertTriangle size={14} />
                                            {error}
                                        </p>
                                    )}
                                    <button 
                                        type="submit"
                                        className="w-full py-3.5 bg-gray-800 hover:bg-gray-700 text-white font-semibold rounded-xl transition-all flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed shadow-md"
                                        disabled={!code.trim() || status === 'validating'}
                                    >
                                        {status === 'validating' ? (
                                            <>
                                                <Loader2 className="animate-spin text-blue-400" size={18} />
                                                <span>Checking Code...</span>
                                            </>
                                        ) : (
                                            'Check Code'
                                        )}
                                    </button>
                                </form>
                            )}

                            {/* Validation Result Card */}
                            {status === 'valid' && validationData && (
                                <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
                                    
                                    <div className="bg-gradient-to-br from-gray-800 to-gray-900 rounded-xl border border-gray-700 p-6 relative overflow-hidden">
                                        {/* Decorative Shine */}
                                        <div className="absolute top-0 right-0 w-32 h-32 bg-white/5 rounded-full blur-3xl -mr-16 -mt-16 pointer-events-none" />
                                        
                                        <div className="flex items-center gap-4 mb-6">
                                            <div className="w-12 h-12 bg-green-500/20 rounded-xl flex items-center justify-center border border-green-500/30">
                                                <CheckCircle className="text-green-400" size={24} />
                                            </div>
                                            <div className="flex-1">
                                                <h3 className="text-lg font-bold text-white">Code Verified</h3>
                                                <div className="flex items-center gap-2 mt-0.5">
                                                    <p className="text-gray-400 text-sm font-mono">{validationData.code}</p>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleCopyShareLink(validationData.code)}
                                                        className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 text-blue-400 hover:text-blue-300 border border-white/10 transition-colors"
                                                        title="Copy shareable redeem link"
                                                    >
                                                        <Share2 size={12} />
                                                        <span>Share Link</span>
                                                    </button>
                                                </div>
                                            </div>
                                        </div>

                                        <div className="space-y-4">
                                            {/* Comparison */}
                                            <div className="grid grid-cols-[1fr,auto,1fr] gap-2 items-center text-sm">
                                                <div className="text-center p-3 bg-gray-950/50 rounded-lg border border-gray-800">
                                                    <p className="text-gray-500 text-xs uppercase mb-1">Current</p>
                                                    <p className="font-semibold text-white capitalize">{validationData.current.tier}</p>
                                                </div>
                                                <ArrowRight className="text-gray-600" size={16} />
                                                <div className="text-center p-3 bg-blue-500/10 rounded-lg border border-blue-500/30 shadow-[0_0_15px_rgba(59,130,246,0.1)]">
                                                    <p className="text-blue-300 text-xs uppercase mb-1">New Plan</p>
                                                    <p className="font-bold text-white capitalize">{validationData.future.tier}</p>
                                                </div>
                                            </div>

                                            {/* Expiry Details */}
                                            <div className="bg-gray-950/30 rounded-lg p-4 text-sm space-y-2 border border-white/5">
                                                <div className="flex justify-between">
                                                    <span className="text-gray-400">Duration</span>
                                                    <span className="text-white font-medium">{formatDuration(validationData.duration)}</span>
                                                </div>
                                                <div className="flex justify-between">
                                                    <span className="text-gray-400">New Expiry</span>
                                                    <span className="text-green-400 font-medium">
                                                        {formatDate(validationData.future.expiresAt)}
                                                    </span>
                                                </div>
                                            </div>
                                            
                                            {/* Warning */}
                                            {validationData.warning && (
                                                <div className="flex items-start gap-2 p-3 bg-amber-500/10 border border-amber-500/20 rounded-lg text-amber-200 text-xs">
                                                    <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                                                    <p>{validationData.warning}</p>
                                                </div>
                                            )}
                                        </div>
                                    </div>

                                    <div className="flex gap-3">
                                        <button
                                            onClick={() => {
                                                setStatus('idle');
                                                setValidationData(null);
                                                setCode('');
                                            }}
                                            className="flex-1 py-3 bg-gray-800 hover:bg-gray-700 text-white font-medium rounded-xl transition-all border border-gray-700"
                                        >
                                            Cancel
                                        </button>
                                        <button
                                            onClick={handleRedeem}
                                            disabled={status === 'redeeming'}
                                            className="flex-[2] py-3 bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 text-white font-bold rounded-xl shadow-lg shadow-blue-500/20 transition-all flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                                        >
                                            {status === 'redeeming' ? (
                                                <>
                                                    <Loader2 className="animate-spin text-white" size={18} />
                                                    <span>Redeeming...</span>
                                                </>
                                            ) : (
                                                'Confirm & Redeem'
                                            )}
                                        </button>
                                    </div>
                                </div>
                            )}

                            {/* Success State */}
                            {status === 'success' && (
                                <div className="text-center py-8">
                                    <div className="inline-flex mb-4 p-4 bg-green-500/10 rounded-full text-green-400">
                                        <CheckCircle size={48} />
                                    </div>
                                    <h2 className="text-2xl font-bold text-white mb-2">
                                        {validationData?.action === 'upgrade' 
                                            ? 'Welcome to Pro! 🚀' 
                                            : 'Redemption Successful! 🎉'
                                        }
                                    </h2>
                                    <p className="text-gray-400">
                                         {validationData?.action === 'upgrade' 
                                            ? 'Upgrade complete. Redirecting to dashboard...' 
                                            : 'Subscription extended. Redirecting to dashboard...'
                                        }
                                    </p>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>
            
            {/* Footer */}
            <div className="text-center mt-8 text-gray-500 text-sm">
                <Link to="/" className="hover:text-white transition-colors">Home</Link>
                <span className="mx-2">•</span>
                <Link to="/pricing" className="hover:text-white transition-colors">Pricing</Link>
                <span className="mx-2">•</span>
                <a href="#" className="hover:text-white transition-colors">Support</a>
            </div>
        </div>
    </div>
  );
};

export default RedeemPage;
