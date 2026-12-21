interface HeaderProps {
  mode: 'free' | 'challenge';
  onModeChange: (mode: 'free' | 'challenge') => void;
  isUppercase: boolean;
  onToggleCase: () => void;
  onOpenParent: () => void;
}

export default function Header({
  mode,
  onModeChange,
  isUppercase,
  onToggleCase,
  onOpenParent,
}: HeaderProps) {
  return (
    <header className="w-full px-2 pb-1.5 pt-[max(0.5rem,env(safe-area-inset-top))] sm:px-4 sm:pt-3">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-2 rounded-[26px] border-2 border-white bg-white/90 px-2.5 py-1.5 shadow-[0_6px_20px_rgba(180,120,60,0.12)] sm:px-4 wide:max-w-[1440px]">
        <div className="flex shrink-0 items-center">
          <img
            src={`${import.meta.env.BASE_URL}icon.svg`}
            alt="SoundSlide"
            className="h-8 w-8 rounded-xl shadow-sm sm:h-9 sm:w-9"
          />
        </div>

        <div
          role="tablist"
          aria-label="Play mode"
          className="flex items-center rounded-full bg-[#FFF4E5] p-1 shadow-inner"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'free'}
            aria-label="Free Play"
            title="Free Play"
            onClick={() => onModeChange('free')}
            className={`flex-1 rounded-full px-4 py-1.5 text-lg font-extrabold transition sm:flex-none sm:text-xl ${
              mode === 'free'
                ? 'bg-[#FF6B6B] text-white shadow-[0_3px_0_#D94F4F]'
                : 'text-[#9A6B4C] hover:bg-white/60'
            }`}
          >
            <span aria-hidden="true">🎨</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'challenge'}
            aria-label="Build the Word"
            title="Build the Word"
            onClick={() => onModeChange('challenge')}
            className={`flex-1 rounded-full px-4 py-1.5 text-lg font-extrabold transition sm:flex-none sm:text-xl ${
              mode === 'challenge'
                ? 'bg-[#3B82F6] text-white shadow-[0_3px_0_#2563EB]'
                : 'text-[#9A6B4C] hover:bg-white/60'
            }`}
          >
            <span aria-hidden="true">🧩</span>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleCase}
            aria-label={`Switch letter case, currently ${isUppercase ? 'uppercase' : 'lowercase'}`}
            title="Toggle ABC / abc"
            className="btn-3d rounded-2xl border-2 border-[#FCD9B8] bg-[#FFF8EE] px-2.5 py-1.5 text-xs font-extrabold text-[#A16207] sm:text-sm"
            style={{ ['--btn-depth' as string]: '#E8B98A' }}
          >
            {isUppercase ? 'ABC' : 'abc'}
          </button>
          <button
            type="button"
            onClick={onOpenParent}
            aria-label="Parent Studio"
            title="Parent Studio"
            className="btn-3d rounded-2xl border-2 border-[#E2E8F0] bg-white px-2.5 py-1.5 text-base font-extrabold text-[#475569] sm:text-lg"
            style={{ ['--btn-depth' as string]: '#CBD5E1' }}
          >
            <span aria-hidden="true">🔒</span>
          </button>
        </div>
      </div>
    </header>
  );
}
