import { Toaster } from 'react-hot-toast';
import { toastIcons } from './notify';

export function AppToaster() {
  return (
    <Toaster
      position="top-center"
      containerStyle={{ top: 16 }}
      toastOptions={{
        duration: 4200,
        style: {
          background: 'var(--card)',
          color: 'var(--foreground)',
          border: '1px solid var(--border)',
          borderRadius: '1rem',
          maxWidth: 'min(24rem, calc(100vw - 2rem))',
          boxShadow: '0 10px 28px color-mix(in srgb, var(--foreground) 14%, transparent)',
        },
        success: {
          icon: toastIcons.success,
        },
        error: {
          duration: 5600,
          icon: toastIcons.error,
        },
        loading: {
          icon: toastIcons.loading,
        },
      }}
    />
  );
}
