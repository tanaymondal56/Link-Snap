import React, { useState, useEffect } from 'react';
import { Helmet } from 'react-helmet-async';
import { useAuth } from '../context/AuthContext';
import { Check, X, Shield, Zap, Globe, Lock, Hammer, Star, Building2, Users, KeyRound, Webhook, HeadsetIcon, BarChart3, FlaskConical, QrCode, Crown, Gift, ArrowRight } from 'lucide-react';
import api from '../api/axios';
import { useNavigate, Link } from 'react-router';
import showToast from '../utils/toastUtils';
import { useRazorpay } from '../hooks/useRazorpay';
import { PricingSkeleton } from '../components/ui/Skeletons';

const PricingPage = () => {
  const { user, refreshUser } = useAuth();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [checkoutLoading, setCheckoutLoading] = useState(null); // null | 'pro' | 'business'
  const [pricing, setPricing] = useState(null);
  const [billingInterval, setBillingInterval] = useState('monthly'); // 'monthly' | 'yearly' | 'one_time'
  const [promoInput, setPromoInput] = useState('');
  const { initiatePayment, processing: rzpProcessing } = useRazorpay();

  useEffect(() => {
    const controller = new AbortController();
    const fetchPricing = async () => {
      try {
        const { data } = await api.get('/subscription/pricing', {
          signal: controller.signal,
        });
        setPricing(data);
      } catch (err) {
        if (err.name === 'CanceledError' || err.code === 'ERR_CANCELED' || controller.signal.aborted) {
          return;
        }
        console.error('Failed to load pricing', err);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    };
    fetchPricing();
    return () => controller.abort();
  }, []);

  const handleCheckout = async (tier, interval) => {
    if (!user) {
        navigate('/login', { state: { from: '/pricing' } });
        return;
    }
    if (!pricing?.tiers?.[tier]) {
        showToast.error('Pricing information unavailable. Please refresh.');
        return;
    }
    // Synchronous guard prevents double-click before React state update propagates
    if (checkoutLoading || rzpProcessing) return;
    
    setCheckoutLoading(tier);
    initiatePayment(
      {
        tier,
        interval,
        userName: user.firstName ? `${user.firstName} ${user.lastName || ''}`.trim() : user.username,
        userEmail: user.email,
      },
      () => {
        showToast.success('🎉 Payment successful! Your Pro plan is now active.');
        setCheckoutLoading(null);
        // Refresh auth context so Pro features unlock immediately across the app
        refreshUser(true).catch(() => {}).finally(() => {
          navigate('/dashboard/settings?upgrade=success');
        });
      },
      (err) => {
        if (err?.message !== 'Payment cancelled') {
          showToast.error(err?.response?.data?.message || err.message || 'Payment failed. Please try again.');
        }
        setCheckoutLoading(null);
      }
    );
  };

  const handleManage = () => {
    navigate('/dashboard/settings');
  };

  const isCurrentPlan = (tier) => {
      if (!user) return tier === 'free';
      return user.subscription?.tier === tier && user.subscription?.status === 'active';
  };

  if (loading) {
      return <PricingSkeleton />;
  }

  const proPrice = billingInterval === 'yearly' 
      ? pricing?.tiers?.pro?.yearly 
      : pricing?.tiers?.pro?.monthly; // both one_time and monthly share the same base price

  return (
    <div className="min-h-screen bg-gray-950 text-white py-20 px-4 sm:px-6 lg:px-8 relative overflow-hidden">
      {/* SEO Meta Tags */}
      <Helmet>
        <title>Pricing | Link Snap - Free & Pro Plans</title>
        <meta name="description" content="Choose from our Free or Pro plans. Get unlimited links, custom aliases, analytics, and more. Plans starting at $0/month." />
        <meta property="og:title" content="Link Snap Pricing" />
        <meta property="og:description" content="Simple pricing, powerful features. Free forever with optional Pro upgrade." />
        <meta property="og:type" content="website" />
        <meta name="twitter:card" content="summary" />
        <meta name="twitter:title" content="Link Snap Pricing" />
      </Helmet>

      <div className="max-w-7xl mx-auto">
        <div className="text-center mb-16">
          <h1 className="text-4xl font-extrabold sm:text-5xl bg-clip-text text-transparent bg-gradient-to-r from-blue-400 to-purple-500 mb-4">
            Simple Pricing, Powerful Features
          </h1>
          <p className="text-xl text-gray-400 max-w-2xl mx-auto">
             Unlock the full potential of your links with our Pro plan. Localized pricing applied at checkout.
          </p>
          
          {/* Toggle */}
          <div className="mt-8 flex justify-center px-4">
             <div className="relative bg-gray-800 p-1.5 rounded-xl flex flex-col sm:flex-row items-center gap-1 sm:gap-0 w-full sm:w-auto">
                <button 
                  onClick={() => setBillingInterval('monthly')}
                  className={`w-full sm:w-auto px-6 py-2.5 rounded-lg text-sm font-semibold transition-all ${billingInterval === 'monthly' ? 'bg-blue-600 text-white shadow-lg' : 'text-gray-400 hover:text-gray-200'}`}
                >
                  Monthly
                </button>
                <button 
                  onClick={() => setBillingInterval('yearly')}
                  className={`w-full sm:w-auto px-6 py-2.5 rounded-lg text-sm font-semibold transition-all ${billingInterval === 'yearly' ? 'bg-blue-600 text-white shadow-lg' : 'text-gray-400 hover:text-gray-200'}`}
                >
                  Yearly <span className="ml-1 text-xs text-green-300 font-normal">-17%</span>
                </button>
                <button 
                  onClick={() => setBillingInterval('one_time')}
                  className={`w-full sm:w-auto px-6 py-2.5 rounded-lg text-sm font-semibold transition-all ${billingInterval === 'one_time' ? 'bg-blue-600 text-white shadow-lg' : 'text-gray-400 hover:text-gray-200'}`}
                  title="Pay manually for exactly 1 month. No auto-renewal."
                >
                  1 Month (One-time)
                </button>
             </div>
          </div>
        </div>

        <div className="reveal-stagger grid grid-cols-1 md:grid-cols-3 gap-8">
          {/* FREE TIER */}
          <div className="relative p-8 bg-gray-900/40 backdrop-blur-xl border border-white/10 rounded-3xl flex flex-col group hover:bg-gray-800/60 hover:shadow-[0_0_40px_-15px_rgba(16,185,129,0.3)] hover:border-emerald-500/30 transition-all duration-500">
            {/* Subtle top accent */}
            <div className="absolute top-0 inset-x-0 h-1 bg-gradient-to-r from-emerald-500/0 via-emerald-500/60 to-emerald-500/0 rounded-t-3xl opacity-50 group-hover:opacity-100 transition-opacity" />
            <div className="mb-4">
                <h3 className="text-xl font-bold text-white flex items-center gap-2">
                    <div className="p-1.5 bg-emerald-500/10 rounded-lg"><Zap size={16} className="text-emerald-400" /></div>
                    Free
                </h3>
                <p className="text-gray-400 text-sm mt-1">Perfect for getting started</p>
            </div>
            <div className="mb-6">
                <span className="text-4xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-white to-gray-300">$0</span>
                <span className="text-gray-500 ml-1">/forever</span>
            </div>
            <button 
                onClick={user?.subscription?.tier === 'pro' && user?.subscription?.status === 'active' ? handleManage : undefined}
                disabled={isCurrentPlan('free') && !(user?.subscription?.tier === 'pro' && user?.subscription?.status === 'active')}
                className={`w-full py-3 rounded-xl font-semibold mb-8 transition-all duration-200 ${
                    isCurrentPlan('free') 
                    ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 cursor-default' 
                    : (user?.subscription?.tier === 'pro' && user?.subscription?.status === 'active'
                        ? 'bg-gray-800 hover:bg-gray-700 text-white shadow-lg'
                        : 'bg-white/5 hover:bg-white/10 text-white border border-white/10 hover:border-white/20 backdrop-blur-md hover:-translate-y-0.5 active:translate-y-0 transform transition-all duration-300')
                }`}
            >
                {isCurrentPlan('free') ? '✓ Current Plan' : (user?.subscription?.tier === 'pro' && user?.subscription?.status === 'active' ? 'Manage Subscription' : 'Get Started — Free')}
            </button>
            <ul className="space-y-3 flex-1">
                <li className="text-xs text-emerald-400/70 uppercase tracking-wider mb-2 font-semibold">What's included</li>
                <li className="flex items-center gap-3 text-sm text-gray-300">
                    <div className="p-0.5 bg-emerald-500/10 rounded-full"><Check size={14} className="text-emerald-400" /></div>
                    <span><strong className="text-white">25</strong> Links / month</span>
                </li>
                <li className="flex items-center gap-3 text-sm text-gray-300">
                    <div className="p-0.5 bg-emerald-500/10 rounded-full"><Check size={14} className="text-emerald-400" /></div>
                    <span><strong className="text-white">1,000</strong> Clicks / month</span>
                </li>
                <li className="flex items-center gap-3 text-sm text-gray-300">
                    <div className="p-0.5 bg-emerald-500/10 rounded-full"><Check size={14} className="text-emerald-400" /></div>
                    30-day Analytics
                </li>
                <li className="flex items-center gap-3 text-sm text-gray-300">
                    <div className="p-0.5 bg-emerald-500/10 rounded-full"><Check size={14} className="text-emerald-400" /></div>
                    Basic QR Codes
                </li>
                <li className="flex items-center gap-3 text-sm text-gray-300">
                    <div className="p-0.5 bg-emerald-500/10 rounded-full"><Check size={14} className="text-emerald-400" /></div>
                    Click Analytics & Referrers
                </li>
                <li className="flex items-center gap-3 text-sm text-gray-300">
                    <div className="p-0.5 bg-emerald-500/10 rounded-full"><Check size={14} className="text-emerald-400" /></div>
                    Random Short IDs
                </li>
                
                <li className="text-xs text-gray-600 uppercase tracking-wider mb-2 mt-5 font-semibold">Pro only</li>
                <li className="flex items-center gap-3 text-sm text-gray-500/70">
                    <X size={15} className="text-gray-700 flex-shrink-0" /> Custom Aliases
                </li>
                <li className="flex items-center gap-3 text-sm text-gray-500/70">
                    <X size={15} className="text-gray-700 flex-shrink-0" /> Link Expiration
                </li>
                <li className="flex items-center gap-3 text-sm text-gray-500/70">
                    <X size={15} className="text-gray-700 flex-shrink-0" /> Password Protection
                </li>
                <li className="flex items-center gap-3 text-sm text-gray-500/70">
                    <X size={15} className="text-gray-700 flex-shrink-0" /> Geo-Analytics & Device Targeting
                </li>
            </ul>
          </div>

          {/* PRO TIER (Highlight) */}
          <div className="relative p-8 bg-gradient-to-b from-gray-800/80 to-gray-900/80 backdrop-blur-xl border border-blue-500/50 rounded-3xl flex flex-col md:scale-105 shadow-[0_0_50px_-12px_rgba(59,130,246,0.5)] z-10 hover:shadow-[0_0_60px_-12px_rgba(59,130,246,0.7)] transition-shadow duration-500">
            <div className="absolute top-0 right-0 md:-mt-3 md:-mr-3 mt-4 mr-4 bg-gradient-to-r from-blue-500 to-purple-500 text-white text-xs font-bold px-4 py-1.5 rounded-full shadow-lg">
                MOST POPULAR
            </div>
            <div className="mb-4">
                <h3 className="text-xl font-bold text-white flex items-center gap-2">
                    <Star className="text-yellow-400 fill-yellow-400 h-5 w-5" /> Pro
                </h3>
                <p className="text-gray-400 text-sm">For power users and creators</p>
            </div>
            <div className="mb-6">
                <span className="text-4xl font-bold">{proPrice?.display || '$9.00'}</span>
                <span className="text-gray-500">/{billingInterval === 'monthly' ? 'mo' : billingInterval === 'yearly' ? 'yr' : '1 month (No renewal)'}</span>
                <div className="text-sm text-gray-400 mt-1">
                    {billingInterval === 'monthly' ? '₹750 / mo' : billingInterval === 'yearly' ? '₹7,500 / yr' : '₹750 for 1 month'} (India)
                </div>
            </div>
            <button 
                onClick={() => {
                    const isPro = user?.subscription?.tier === 'pro' && user?.subscription?.status === 'active';
                    const isPlanMatches = isPro && user?.subscription?.billingCycle === billingInterval;
                    if (isPro && !isPlanMatches) {
                        handleManage();
                    } else {
                        handleCheckout('pro', billingInterval);
                    }
                }}
                disabled={(isCurrentPlan('pro') && user?.subscription?.billingCycle === billingInterval) || checkoutLoading === 'pro' || rzpProcessing}
                className={`w-full py-3 rounded-xl font-bold mb-8 transition-all ${
                    isCurrentPlan('pro') && user?.subscription?.billingCycle === billingInterval
                    ? 'bg-green-600/20 text-green-400 border border-green-500/50 cursor-default'
                    : 'bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 text-white shadow-lg hover:shadow-blue-500/25'
                }`}
            >
                {isCurrentPlan('pro') && user?.subscription?.billingCycle === billingInterval 
                    ? 'Active Plan' 
                    : (user?.subscription?.tier === 'pro' && user?.subscription?.status === 'active' ? 'Manage Subscription' : 'Upgrade Now')}
            </button>
            <div className="text-center mb-6 -mt-5">
              <Link 
                to="/redeem" 
                className="inline-flex items-center gap-1.5 text-xs text-purple-400 hover:text-purple-300 transition-colors"
              >
                <Gift size={13} className="text-pink-400" />
                <span>Have a promo code? <strong>Redeem here</strong></span>
              </Link>
            </div>
            <ul className="space-y-3 flex-1">
                <li className="text-xs text-amber-400 uppercase tracking-wider mb-2">Everything in Free, plus:</li>
                <li className="flex items-center gap-3 text-sm text-white">
                    <div className="p-1 bg-blue-500/20 rounded-full"><Zap size={14} className="text-blue-400" /></div>
                    <strong>500 Links</strong> / month (20x more)
                </li>
                <li className="flex items-center gap-3 text-sm text-white">
                    <div className="p-1 bg-blue-500/20 rounded-full"><Zap size={14} className="text-blue-400" /></div>
                    <strong>50,000 Clicks</strong> / month (50x more)
                </li>
                <li className="flex items-center gap-3 text-sm text-white">
                    <div className="p-1 bg-purple-500/20 rounded-full"><Globe size={14} className="text-purple-400" /></div>
                    <strong>Custom Aliases</strong> (my-brand)
                </li>
                <li className="flex items-center gap-3 text-sm text-white">
                    <div className="p-1 bg-amber-500/20 rounded-full"><Lock size={14} className="text-amber-400" /></div>
                    <strong>Link Expiration</strong> (auto-disable)
                </li>
                <li className="flex items-center gap-3 text-sm text-white">
                    <div className="p-1 bg-green-500/20 rounded-full"><Shield size={14} className="text-green-400" /></div>
                    <strong>Password Protection</strong>
                </li>
                <li className="flex items-center gap-3 text-sm text-white">
                    <div className="p-1 bg-cyan-500/20 rounded-full"><Globe size={14} className="text-cyan-400" /></div>
                    <strong>Geo-Analytics</strong> (country, city)
                </li>
                <li className="flex items-center gap-3 text-sm text-white">
                    <div className="p-1 bg-blue-500/20 rounded-full"><Zap size={14} className="text-blue-400" /></div>
                    <strong>1-Year</strong> Analytics History
                </li>
                <li className="flex items-center gap-3 text-sm text-white">
                    <div className="p-1 bg-rose-500/20 rounded-full"><Zap size={14} className="text-rose-400" /></div>
                    <strong>Device Targeting</strong> (redirect by OS)
                </li>
                <li className="flex items-center gap-3 text-sm text-white">
                    <div className="p-1 bg-orange-500/20 rounded-full"><Zap size={14} className="text-orange-400" /></div>
                    <strong>Time-Based Redirects</strong>
                </li>
                <li className="flex items-center gap-3 text-sm text-white">
                    <div className="p-1 bg-violet-500/20 rounded-full"><Globe size={14} className="text-violet-400" /></div>
                    <strong>Link-in-Bio Pages</strong>
                </li>
            </ul>
            
            {/* Upcoming Features */}
            <div className="mt-6 pt-4 border-t border-white/10">
                <p className="text-xs text-gray-500 uppercase tracking-wider mb-2">Coming Soon:</p>
                <ul className="space-y-2">
                    <li className="flex items-center gap-2 text-xs text-gray-400">
                        <Hammer size={12} className="text-amber-400" /> Click Limits
                    </li>
                    <li className="flex items-center gap-2 text-xs text-gray-400">
                        <Hammer size={12} className="text-amber-400" /> Link Rotation (A/B Testing)
                    </li>
                    <li className="flex items-center gap-2 text-xs text-gray-400">
                        <Hammer size={12} className="text-amber-400" /> UTM Builder
                    </li>
                    <li className="flex items-center gap-2 text-xs text-gray-400">
                        <Hammer size={12} className="text-amber-400" /> Custom QR Styles
                    </li>
                    <li className="flex items-center gap-2 text-xs text-gray-400">
                        <Hammer size={12} className="text-amber-400" /> API Access
                    </li>
                </ul>
                <Link 
                    to="/roadmap" 
                    className="inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300 mt-3 transition-colors"
                >
                    View full roadmap →
                </Link>
            </div>
             <p className="text-xs text-gray-500 mt-4 text-center">
                * Local pricing calculated at checkout.
            </p>
          </div>

          {/* BUSINESS TIER (Coming Soon - Extraordinary disabled card) */}
          <div className="relative p-8 rounded-3xl flex flex-col overflow-hidden group backdrop-blur-xl">
            {/* Animated gradient border */}
            <div className="absolute inset-0 rounded-3xl bg-gradient-to-br from-amber-500/20 via-orange-500/10 to-rose-500/20 opacity-60 group-hover:opacity-80 transition-opacity duration-500" />
            <div className="absolute inset-[1px] rounded-3xl bg-gray-900/40 backdrop-blur-3xl" />
            
            {/* Decorative corner glow */}
            <div className="absolute -top-20 -right-20 w-40 h-40 bg-amber-500/8 rounded-full blur-3xl group-hover:bg-amber-500/15 transition-colors duration-500" />
            <div className="absolute -bottom-20 -left-20 w-40 h-40 bg-rose-500/8 rounded-full blur-3xl group-hover:bg-rose-500/15 transition-colors duration-500" />

            {/* COMING SOON ribbon */}
            <div className="absolute top-5 -right-8 rotate-45 bg-gradient-to-r from-amber-600 to-orange-600 text-white text-[10px] font-bold uppercase tracking-widest px-10 py-1 shadow-lg z-10">
                Coming Soon
            </div>

            {/* Content */}
            <div className="relative z-[1]">
              <div className="mb-4">
                  <h3 className="text-xl font-bold text-white flex items-center gap-2">
                      <div className="p-1.5 bg-amber-500/10 rounded-lg border border-amber-500/20">
                        <Crown size={16} className="text-amber-400" />
                      </div>
                      Business
                  </h3>
                  <p className="text-gray-400 text-sm mt-1">For teams & enterprise scale</p>
              </div>
              <div className="mb-6">
                  <span className="text-4xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-amber-300 to-orange-400">
                      {billingInterval === 'yearly' ? '$490' : '$49'}
                  </span>
                  <span className="text-gray-500 ml-1">/{billingInterval === 'yearly' ? 'yr' : 'mo'}</span>
              </div>
              
              <button 
                  disabled
                  className="w-full py-3 rounded-xl font-bold mb-8 bg-gradient-to-r from-amber-600/20 to-orange-600/20 text-amber-400/70 border border-amber-500/20 cursor-not-allowed"
              >
                  Coming Soon
              </button>

              <ul className="space-y-3 flex-1">
                  <li className="text-xs text-amber-400/50 uppercase tracking-wider mb-2 font-semibold">Everything in Pro, plus:</li>
                  <li className="flex items-center gap-3 text-sm text-gray-400">
                      <div className="p-1 bg-amber-500/10 rounded-full"><Zap size={14} className="text-amber-500/60" /></div>
                      <strong className="text-gray-300">Unlimited</strong>&nbsp;Links & Clicks
                  </li>
                  <li className="flex items-center gap-3 text-sm text-gray-400">
                      <div className="p-1 bg-purple-500/10 rounded-full"><Globe size={14} className="text-purple-400/60" /></div>
                      <strong className="text-gray-300">Custom Domains</strong>&nbsp;(your-brand.co)
                  </li>
                  <li className="flex items-center gap-3 text-sm text-gray-400">
                      <div className="p-1 bg-blue-500/10 rounded-full"><Users size={14} className="text-blue-400/60" /></div>
                      <strong className="text-gray-300">Team Collaboration</strong>&nbsp;(5 seats)
                  </li>
                  <li className="flex items-center gap-3 text-sm text-gray-400">
                      <div className="p-1 bg-cyan-500/10 rounded-full"><KeyRound size={14} className="text-cyan-400/60" /></div>
                      SSO / SAML Authentication
                  </li>
                  <li className="flex items-center gap-3 text-sm text-gray-400">
                      <div className="p-1 bg-green-500/10 rounded-full"><Webhook size={14} className="text-green-400/60" /></div>
                      API & Webhooks
                  </li>
                  <li className="flex items-center gap-3 text-sm text-gray-400">
                      <div className="p-1 bg-rose-500/10 rounded-full"><HeadsetIcon size={14} className="text-rose-400/60" /></div>
                      Priority Support
                  </li>
                  <li className="flex items-center gap-3 text-sm text-gray-400">
                      <div className="p-1 bg-indigo-500/10 rounded-full"><BarChart3 size={14} className="text-indigo-400/60" /></div>
                      Advanced Analytics & Reports
                  </li>
                  <li className="flex items-center gap-3 text-sm text-gray-400">
                      <div className="p-1 bg-orange-500/10 rounded-full"><FlaskConical size={14} className="text-orange-400/60" /></div>
                      A/B Testing & Link Rotation
                  </li>
                  <li className="flex items-center gap-3 text-sm text-gray-400">
                      <div className="p-1 bg-teal-500/10 rounded-full"><QrCode size={14} className="text-teal-400/60" /></div>
                      White-Label QR Codes
                  </li>
                  <li className="flex items-center gap-3 text-sm text-gray-400">
                      <div className="p-1 bg-emerald-500/10 rounded-full"><Shield size={14} className="text-emerald-400/60" /></div>
                      99.9% Uptime SLA
                  </li>
              </ul>

              {/* frosted footer */}
              <div className="mt-6 pt-4 border-t border-white/5">
                <p className="text-xs text-gray-500 text-center">
                  Interested? <Link to="/roadmap" className="text-amber-400/70 hover:text-amber-300 transition-colors">View our roadmap</Link> for launch timeline.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Promo Code & Voucher Redemption Banner */}
        <div className="mt-16 relative overflow-hidden rounded-3xl border border-purple-500/30 bg-gradient-to-r from-purple-950/40 via-gray-900/60 to-blue-950/40 backdrop-blur-xl p-8 sm:p-10 shadow-2xl">
          {/* Subtle Ambient Glow */}
          <div className="absolute top-0 right-0 w-80 h-80 bg-purple-500/10 rounded-full blur-3xl pointer-events-none -mr-20 -mt-20" />
          <div className="absolute bottom-0 left-0 w-80 h-80 bg-blue-500/10 rounded-full blur-3xl pointer-events-none -ml-20 -mb-20" />

          <div className="relative z-10 flex flex-col lg:flex-row items-center justify-between gap-8">
            <div className="max-w-xl text-center lg:text-left space-y-3">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-purple-500/20 border border-purple-500/30 text-purple-300 text-xs font-semibold uppercase tracking-wider">
                <Gift size={14} className="text-pink-400" />
                Voucher & Promo Redemption
              </div>
              <h2 className="text-2xl sm:text-3xl font-bold text-white">
                Have a Promo Code or Gift Voucher?
              </h2>
              <p className="text-gray-400 text-sm sm:text-base leading-relaxed">
                Unlock instant access to Pro or Business features, trial passes, or extended subscriptions without paying upfront.
              </p>
            </div>

            {/* Quick-Redeem Input Form */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const clean = promoInput.trim().toUpperCase();
                if (clean) {
                  navigate(`/redeem?code=${encodeURIComponent(clean)}`);
                } else {
                  navigate('/redeem');
                }
              }}
              className="w-full lg:w-auto flex flex-col sm:flex-row items-center gap-3"
            >
              <div className="relative w-full sm:w-72">
                <input
                  id="promo-code-input"
                  name="promoCode"
                  type="text"
                  placeholder="Enter code (e.g. PROMO50)"
                  value={promoInput}
                  onChange={(e) => setPromoInput(e.target.value.toUpperCase())}
                  autoComplete="off"
                  className="w-full bg-gray-900/90 border border-purple-500/30 rounded-xl px-4 py-3.5 text-white placeholder-gray-500 font-mono text-sm focus:outline-none focus:border-purple-400 focus:ring-1 focus:ring-purple-400 transition-all uppercase"
                />
              </div>
              <button
                type="submit"
                className="w-full sm:w-auto px-6 py-3.5 bg-gradient-to-r from-purple-600 to-blue-600 hover:from-purple-500 hover:to-blue-500 text-white font-bold rounded-xl shadow-lg shadow-purple-500/20 transition-all flex items-center justify-center gap-2 shrink-0 hover:scale-[1.02] active:scale-95"
              >
                <span>Redeem Code</span>
                <ArrowRight size={16} />
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
};

export default PricingPage;
