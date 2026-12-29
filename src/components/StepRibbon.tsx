import React from 'react';
import { STAGES, type StageKey, type StageStates } from '../../shared/types';
import { Check } from 'lucide-react';

interface StepRibbonProps {
  currentStage: StageKey;
  stageStates: StageStates;
  onSelect: (stage: StageKey) => void;
}

export const StepRibbon: React.FC<StepRibbonProps> = ({
  currentStage,
  stageStates,
  onSelect,
}) => {
  return (
    <nav className="step-ribbon" aria-label="知识树七步流程">
      {STAGES.map((st) => {
        const status = stageStates[st.key] ?? 'todo';
        const isActive = currentStage === st.key;
        const isVerified = status === 'verified';
        return (
          <button
            key={st.key}
            type="button"
            className={`step-pill ${isActive ? 'active' : ''} ${isVerified ? 'verified' : ''}`}
            onClick={() => onSelect(st.key)}
            title={`${st.no} ${st.name}（${st.subtitle}）`}
          >
            {isVerified ? <Check size={13} strokeWidth={2.8} /> : <span className="dot" />}
            <span>
              {st.no} {st.name}
            </span>
          </button>
        );
      })}
    </nav>
  );
};
