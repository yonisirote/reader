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
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-2 gap-y-1.5 rounded-[26px] border-2 border-white bg-white/90 px-2.5 py-2 shadow-[0_6px_20px_rgba(180,120,60,0.12)] sm:flex-nowrap sm:px-4 wide:max-w-[1440px] wide:py-1.5">
        <div className="flex shrink-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-[#FFD166] to-[#FF9F68] text-lg shadow-[0_3px_0_#E58A52] sm:h-9 sm:w-9 sm:text-xl"
          >
            🔊
          </span>
          <span className="text-base font-extrabold leading-none tracking-tight text-[#2B2A3B] sm:text-xl">
            Sound<span className="text-[#FF6B6B]">Slide</span>
          </span>
        </div>

        <div
          role="tablist"
          aria-label="Play mode"
          className="order-3 flex w-full items-center rounded-full bg-[#FFF4E5] p-1 shadow-inner sm:order-none sm:w-auto"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'free'}
            onClick={() => onModeChange('free')}
            className={`flex-1 whitespace-nowrap rounded-full px-2.5 py-1.5 text-xs font-extrabold transition sm:flex-none sm:px-4 sm:text-sm ${
              mode === 'free'
                ? 'bg-[#FF6B6B] text-white shadow-[0_3px_0_#D94F4F]'
                : 'text-[#9A6B4C] hover:bg-white/60'
            }`}
          >
            ✨ Free Play
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'challenge'}
            onClick={() => onModeChange('challenge')}
            className={`flex-1 whitespace-nowrap rounded-full px-2.5 py-1.5 text-xs font-extrabold transition sm:flex-none sm:px-4 sm:text-sm ${
              mode === 'challenge'
                ? 'bg-[#3B82F6] text-white shadow-[0_3px_0_#2563EB]'
                : 'text-[#9A6B4C] hover:bg-white/60'
            }`}
          >
            🧩 Build the Word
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
            aria-label="Open Parent Studio"
            className="btn-3d rounded-2xl border-2 border-[#E2E8F0] bg-white px-2.5 py-1.5 text-xs font-extrabold text-[#475569] sm:text-sm"
            style={{ ['--btn-depth' as string]: '#CBD5E1' }}
          >
            🔒 <span className="hidden sm:inline">Parent</span>
            <span className="sm:hidden">Parent</span>
          </button>
        </div>
      </div>
    </header>
  );
}
