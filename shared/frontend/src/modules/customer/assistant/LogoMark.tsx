import { useId } from 'react';

/**
 * The assistant's thinking mark, made from the AutoSense logo: the crossed wrenches on the orange tile. While the
 * assistant works, the two wrenches turn the opposite way, close into one bar and open into the X again, like
 * tightening a bolt; when the answer is ready the tile settles with a small pop.
 */
export function LogoMark({ state, size = 24 }: { state: 'idle' | 'think' | 'done'; size?: number }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} className={`ag-mark ag-mark-${state}`} aria-hidden="true">
      <defs>
        <linearGradient id={`${id}g`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ff8a3d" />
          <stop offset="1" stopColor="#e2550f" />
        </linearGradient>
        <mask id={`${id}m`} maskUnits="userSpaceOnUse" x="-60" y="-60" width="120" height="120">
          <rect x="-60" y="-60" width="120" height="120" fill="#fff" />
          <rect x="-4.6" y="-52" width="9.2" height="18" rx="1.5" fill="#000" />
          <rect x="-4.6" y="34" width="9.2" height="18" rx="1.5" fill="#000" />
        </mask>
        {/* One double open-ended wrench, upright, centred on 0,0 */}
        <g id={`${id}w`} mask={`url(#${id}m)`}>
          <rect x="-5.2" y="-30" width="10.4" height="60" rx="5" />
          <circle cy="-32" r="12.5" />
          <circle cy="32" r="12.5" />
        </g>
      </defs>
      <rect className="ag-mark-tile" width="100" height="100" rx="24" fill={`url(#${id}g)`} />
      <g transform="translate(50 50) scale(.92)" fill="#fff">
        <g className="ag-mark-a"><use href={`#${id}w`} /></g>
        <g className="ag-mark-b"><use href={`#${id}w`} /></g>
      </g>
    </svg>
  );
}
