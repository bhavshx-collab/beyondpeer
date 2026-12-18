import React from 'react';

interface StudableLogoProps {
  variant?: 'horizontal' | 'symbol';
  size?: 'sm' | 'md' | 'lg';
  tone?: 'auto' | 'light' | 'dark' | 'mono';
  className?: string;
}

const SYMBOL_SIZES = {
  sm: 25,
  md: 31,
  lg: 38,
};

const WORDMARK_CLASSES = {
  sm: 'text-[17px]',
  md: 'text-[20px]',
  lg: 'text-[24px]',
};

/**
 * BeyondPeer brand mark ("Counterpoint"):
 * Two geometric figures leaning toward a shared negative-space channel.
 */
export const StudableLogo: React.FC<StudableLogoProps> = ({
  variant = 'horizontal',
  size = 'md',
  tone = 'auto',
  className = '',
}) => {
  const px = SYMBOL_SIZES[size];

  const primaryFill =
    tone === 'mono'
      ? 'currentColor'
      : tone === 'light'
      ? '#171717'
      : tone === 'dark'
      ? '#F5F2EA'
      : 'var(--editorial-ink, var(--text-primary))';

  const accentFill =
    tone === 'mono'
      ? 'currentColor'
      : tone === 'light'
      ? '#244FC5'
      : tone === 'dark'
      ? '#6F95FF'
      : 'var(--editorial-cobalt, var(--accent))';

  return (
    <span className={`inline-flex items-center gap-1 select-none ${className}`}>
      <svg
        width={px}
        height={px}
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden={variant === 'horizontal' ? true : undefined}
        aria-label={variant === 'symbol' ? 'BeyondPeer' : undefined}
        className="shrink-0"
      >
        <path
          d="M10 10H36C45.941 10 54 18.059 54 27H39C39 23.686 35.866 21 32 21H22V31H10V10Z"
          fill={primaryFill}
        />
        <path
          d="M54 54H28C18.059 54 10 45.941 10 37H25C25 40.314 28.134 43 32 43H42V33H54V54Z"
          fill={accentFill}
        />
      </svg>

      {variant === 'horizontal' && (
        <span
          className={`font-display font-extrabold tracking-[-0.055em] leading-none ${WORDMARK_CLASSES[size]}`}
          style={{ color: primaryFill }}
        >
          beyondpeer
          <span style={{ color: accentFill }}>.</span>
        </span>
      )}
    </span>
  );
};
