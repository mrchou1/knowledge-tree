import React, { createContext, useCallback, useContext, useState } from 'react';
import { CheckCircle2, Info, AlertCircle } from 'lucide-react';

export interface ToastItem {
  id: string;
  tone: 'green' | 'gold' | 'brick';
  text: string;
}

interface ToastCtx {
  notify: (text: string, tone?: 'green' | 'gold' | 'brick') => void;
}

const ToastContext = createContext<ToastCtx>({ notify: () => {} });

export const useToast = () => useContext(ToastContext);

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [items, setItems] = useState<ToastItem[]>([]);

  const notify = useCallback((text: string, tone: 'green' | 'gold' | 'brick' = 'green') => {
    const id = `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setItems((prev) => [...prev.slice(-2), { id, tone, text }]);
    window.setTimeout(() => {
      setItems((prev) => prev.filter((x) => x.id !== id));
    }, 2800);
  }, []);

  return (
    <ToastContext.Provider value={{ notify }}>
      {children}
      <div className="toast-stack" aria-live="polite">
        {items.map((it) => (
          <div key={it.id} className={`toast-pill ${it.tone}`}>
            {it.tone === 'green' ? (
              <CheckCircle2 size={15} />
            ) : it.tone === 'brick' ? (
              <AlertCircle size={15} />
            ) : (
              <Info size={15} />
            )}
            <span>{it.text}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
};
