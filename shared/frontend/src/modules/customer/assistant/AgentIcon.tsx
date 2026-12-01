import { useId } from 'react';
import { Orb, type OrbState } from './Orb';

/** The AutoSense crossed wrenches in white, centred, for drawing over the orb. */
function LogoWrenches() {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  return (
    <svg viewBox="-50 -50 100 100" className="ag-icon-logo" aria-hidden="true">
      <defs>
        <mask id={`${id}m`} maskUnits="userSpaceOnUse" x="-60" y="-60" width="120" height="120">
          <rect x="-60" y="-60" width="120" height="120" fill="#fff" />
          <rect x="-4.6" y="-52" width="9.2" height="18" rx="1.5" fill="#000" />
          <rect x="-4.6" y="34" width="9.2" height="18" rx="1.5" fill="#000" />
        </mask>
        <g id={`${id}w`} mask={`url(#${id}m)`}>
          <rect x="-5.2" y="-30" width="10.4" height="60" rx="5" />
          <circle cy="-32" r="12.5" />
          <circle cy="32" r="12.5" />
        </g>
      </defs>
      <g fill="#fff" transform="scale(.62)">
        <use href={`#${id}w`} transform="rotate(45)" />
        <use href={`#${id}w`} transform="rotate(-45)" />
      </g>
    </svg>
  );
}

/**
 * The assistant's icon: the AutoSense wrenches over the living orb (its light ribbons show the assistant's state),
 * inside a thin, slowly turning colour ring. Used on the launcher and in the chat header.
 */
export function AgentIcon({ state, size }: { state: OrbState; size: number }) {
  return (
    <span className="ag-icon" aria-hidden="true">
      <span className="ag-icon-in" style={{ width: size, height: size }}>
        <Orb state={state} size={size} />
        <LogoWrenches />
      </span>
    </span>
  );
}
