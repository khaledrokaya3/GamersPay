import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff } from 'lucide-react';
import { api } from '../../shared/api/client';
import { Modal } from '../../shared/ui/modal';
import { Button } from '../../shared/ui/button';
import { notifyError, notifySuccess } from '../../shared/ui/notify';
import type { ManagedAccountDto, ManagedAccountInput } from '../../contract/managed-accounts';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  account: ManagedAccountDto | null;
}

const COMMON_PLATFORMS = ['Razer', 'Huawei', 'Google', 'Steam', 'Binance', 'Bybit', 'Other'];

function ManagedAccountForm({
  account,
  onClose,
}: {
  account: ManagedAccountDto | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const initialPlatform = account
    ? COMMON_PLATFORMS.includes(account.platformType)
      ? account.platformType
      : 'Other'
    : 'Razer';
  const initialCustomPlatform =
    account && !COMMON_PLATFORMS.includes(account.platformType) ? account.platformType : '';

  const [platformType, setPlatformType] = useState(initialPlatform);
  const [customPlatform, setCustomPlatform] = useState(initialCustomPlatform);
  const [email, setEmail] = useState(account?.email ?? '');
  const [password, setPassword] = useState(account?.password ?? '');
  const [balance, setBalance] = useState(account?.balance ?? '');
  const [notes, setNotes] = useState(account?.notes ?? '');
  const [showPassword, setShowPassword] = useState(false);

  const saveMutation = useMutation({
    mutationFn: async (payload: ManagedAccountInput) => {
      if (account) {
        return api<ManagedAccountDto>(`/managed-accounts/${account.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      }
      return api<ManagedAccountDto>('/managed-accounts', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      notifySuccess(t('toast.saved'));
      void queryClient.invalidateQueries({ queryKey: ['managed-accounts'] });
      onClose();
    },
    onError: (err) => {
      notifyError(err);
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const finalPlatform =
      platformType === 'Other' && customPlatform.trim() ? customPlatform.trim() : platformType;

    if (!finalPlatform) return;
    if (!email.trim() || !password) return;

    saveMutation.mutate({
      platformType: finalPlatform,
      email: email.trim(),
      password,
      balance: balance.trim() || null,
      notes: notes.trim() || null,
    });
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label className="block text-xs font-semibold text-slate-300 mb-1">
          {t('managedAccounts.platform')}
        </label>
        <div className="grid grid-cols-3 gap-1.5 mb-2">
          {COMMON_PLATFORMS.map((p) => (
            <button
              type="button"
              key={p}
              onClick={() => setPlatformType(p)}
              className={`py-1.5 px-2 rounded-lg text-xs font-bold transition-all border ${
                platformType === p
                  ? 'bg-purple-600/30 border-purple-500 text-white shadow-[0_0_10px_rgba(168,85,247,0.3)]'
                  : 'bg-slate-900/60 border-slate-700/60 text-slate-400 hover:text-white'
              }`}
            >
              {p}
            </button>
          ))}
        </div>
        {platformType === 'Other' && (
          <input
            type="text"
            required
            value={customPlatform}
            onChange={(e) => setCustomPlatform(e.target.value)}
            placeholder={t('managedAccounts.customPlatformPlaceholder')}
            className="w-full rounded-xl border border-[#1A1D2E] bg-[#0B0C16] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-[#8B5CF6] focus:ring-1 focus:ring-[#8B5CF6]/40 focus:outline-none transition-colors"
          />
        )}
      </div>

      <div>
        <label className="block text-xs font-semibold text-slate-300 mb-1">
          {t('managedAccounts.emailOrUser')}
        </label>
        <input
          type="text"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="example@gmail.com / username"
          className="w-full rounded-xl border border-[#1A1D2E] bg-[#0B0C16] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-[#8B5CF6] focus:ring-1 focus:ring-[#8B5CF6]/40 focus:outline-none transition-colors font-mono"
        />
      </div>

      <div>
        <label className="block text-xs font-semibold text-slate-300 mb-1">
          {t('managedAccounts.password')}
        </label>
        <div className="relative">
          <input
            type={showPassword ? 'text' : 'password'}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••••••"
            className="w-full rounded-xl border border-[#1A1D2E] bg-[#0B0C16] px-3.5 py-2.5 pe-10 text-sm text-white placeholder-slate-500 focus:border-[#8B5CF6] focus:ring-1 focus:ring-[#8B5CF6]/40 focus:outline-none transition-colors font-mono"
          />
          <button
            type="button"
            onClick={() => setShowPassword(!showPassword)}
            className="absolute end-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white p-1"
          >
            {showPassword ? (
              <EyeOff className="h-4 w-4 text-amber-400" />
            ) : (
              <Eye className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>

      <div>
        <label className="block text-xs font-semibold text-slate-300 mb-1">
          {t('managedAccounts.balance')}
        </label>
        <input
          type="text"
          value={balance}
          onChange={(e) => setBalance(e.target.value)}
          placeholder={t('managedAccounts.balancePlaceholder')}
          className="w-full rounded-xl border border-[#1A1D2E] bg-[#0B0C16] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-[#8B5CF6] focus:ring-1 focus:ring-[#8B5CF6]/40 focus:outline-none transition-colors"
        />
      </div>

      <div>
        <label className="block text-xs font-semibold text-slate-300 mb-1">
          {t('managedAccounts.notes')}
        </label>
        <textarea
          rows={2}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder={t('managedAccounts.notesPlaceholder')}
          className="w-full rounded-xl border border-[#1A1D2E] bg-[#0B0C16] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-[#8B5CF6] focus:ring-1 focus:ring-[#8B5CF6]/40 focus:outline-none transition-colors resize-none"
        />
      </div>

      <div className="flex justify-end gap-2 pt-3 border-t border-[#1A1D2E]">
        <Button
          variant="ghost"
          type="button"
          onClick={onClose}
          className="rounded-xl text-slate-400 hover:text-white hover:bg-[#141628]"
        >
          {t('common.cancel')}
        </Button>
        <Button
          type="submit"
          disabled={saveMutation.isPending}
          className="bg-gradient-to-r from-[#8B5CF6] to-[#6366F1] shadow-[0_0_15px_rgba(139,92,246,0.35)] hover:brightness-110 active:scale-95 text-white font-bold rounded-xl px-5"
        >
          {saveMutation.isPending ? t('common.saving') : t('common.save')}
        </Button>
      </div>
    </form>
  );
}

export function ManagedAccountModal({ isOpen, onClose, account }: Props) {
  const { t } = useTranslation();

  return (
    <Modal
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={account ? t('managedAccounts.editAccount') : t('managedAccounts.addAccount')}
    >
      {isOpen ? (
        <ManagedAccountForm
          key={account ? account.id : 'new-account'}
          account={account}
          onClose={onClose}
        />
      ) : null}
    </Modal>
  );
}
