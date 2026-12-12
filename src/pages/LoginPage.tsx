import React, { useState } from 'react';
import { Eye, EyeOff, LogIn } from 'lucide-react';
import { Navbar } from '../components/Navbar.tsx';
import { Footer } from '../components/Footer.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { LiquidButton } from '../components/LiquidButton.tsx';
import { GlassAuthBackdrop, AuthModeSwitch } from '../components/GlassAuthBackdrop.tsx';

interface LoginPageProps {
  onNavigate: (
    path: string,
    opts?: { replace?: boolean; resetStack?: boolean; popToExisting?: boolean }
  ) => void;
  onPopToRoot?: (root?: string) => void;
  redirectAfter?: string;
}

export function LoginPage({
  onNavigate,
  onPopToRoot,
  redirectAfter = '/chats',
}: LoginPageProps) {
  const { loginAccount, loading, platformStatus } = useAuth();
  const { showToast } = useToast();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!username.trim() || !password) {
      setError('Username and password are required.');
      return;
    }

    try {
      await loginAccount({ username: username.trim(), password });
      showToast('Signed in securely.', 'success');
      onNavigate(redirectAfter, { replace: true, resetStack: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign in failed.';
      setError(msg);
      showToast(msg, 'error');
    }
  };

  return (
    <div className="relative min-h-screen flex flex-col bg-[#F8FAFC] dark:bg-[#0B141A] text-slate-900 dark:text-slate-100">
      <GlassAuthBackdrop />
      <Navbar onNavigate={onNavigate} onPopToRoot={onPopToRoot} currentPath="/login" />

      <main className="relative z-10 flex-1 flex items-center justify-center px-4 py-10">
        <div className="lg-card lg-lens w-full max-w-md rounded-2xl bg-white dark:bg-[#111B21] border border-slate-200 dark:border-slate-800 shadow-sm p-6 sm:p-8 space-y-6">
          <AuthModeSwitch mode="login" onNavigate={onNavigate} />

          <div className="space-y-1.5">
            <h1 className="text-2xl font-display font-bold text-slate-900 dark:text-white">
              Sign in to p2p chats
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Enter your @username and password to access your encrypted conversations.
            </p>
          </div>

          {platformStatus?.maintenanceMode && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-xs font-medium text-amber-800 dark:text-amber-300">
              {platformStatus.maintenanceBanner || 'Platform is temporarily in maintenance mode.'}
            </div>
          )}

          {error && (
            <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs font-medium text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Username
              </label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Your @username"
                autoComplete="username"
                required
                className="lg-field w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-[#00A884]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Password
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  autoComplete="current-password"
                  required
                  className="lg-field w-full pl-3.5 pr-11 py-2.5 rounded-xl bg-slate-50 dark:bg-[#202C33] border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-[#00A884]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <LiquidButton
              type="submit"
              disabled={loading}
              className="w-full !mt-6 px-4 text-[15px] min-h-[50px]"
            >
              <LogIn className="w-4 h-4" />
              {loading ? 'Signing in...' : 'Sign In'}
            </LiquidButton>
          </form>

          <p className="text-center text-xs text-slate-600 dark:text-slate-400">
            New to p2p chats?{' '}
            <button
              type="button"
              onClick={() => onNavigate('/register', { replace: true })}
              className="font-semibold text-[#00A884] hover:underline"
            >
              Create an account
            </button>
          </p>
        </div>
      </main>

      <Footer onNavigate={onNavigate} />
    </div>
  );
}
