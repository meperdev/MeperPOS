"use client";

import { useId } from "react";
import { cn } from "@/lib/utils";

interface SettledStampProps {
  /** One word: the band of the stamp holds it whole. "Saldado", "Pagado"… */
  label: string;
  testId?: string;
  className?: string;
}

/**
 * The settled state as a rubber stamp: a double ring crossed by a band with the
 * verdict, slightly turned and with worn ink. It takes the color of the text,
 * so it follows the theme, and it is a drawing: the word is read once, from the
 * hidden text.
 */
export function SettledStamp({ label, testId, className }: SettledStampProps) {
  const id = useId();
  const ink = `${id}-ink`;
  const outside = `${id}-outside`;

  return (
    <span
      data-testid={testId}
      className={cn("block shrink-0 text-success-text", className)}
    >
      <span className="sr-only">{label}</span>
      <svg
        aria-hidden="true"
        viewBox="0 0 108 88"
        className="block h-[78px] w-24 -rotate-12"
        fill="none"
        stroke="currentColor"
      >
        <defs>
          {/* Worn ink: small gaps, never large enough to break a letter. */}
          <filter id={ink} x="-5%" y="-5%" width="110%" height="110%">
            <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="7" result="grain" />
            <feColorMatrix in="grain" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -7 5.1" result="holes" />
            <feComposite in="SourceGraphic" in2="holes" operator="in" />
          </filter>
          {/* The rings stop where the band crosses them. */}
          <mask id={outside}>
            <rect width="108" height="88" fill="white" stroke="none" />
            <rect x="0" y="28" width="108" height="32" fill="black" stroke="none" />
          </mask>
        </defs>
        <g filter={`url(#${ink})`}>
          <g mask={`url(#${outside})`}>
            <circle cx="54" cy="44" r="41" strokeWidth="2.5" />
            <circle cx="54" cy="44" r="35.5" strokeWidth="1" />
            <path d="M48 17.5l4.5 4.5 8.5-9" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M42 68h24M47 73h14" strokeWidth="1.5" strokeLinecap="round" />
          </g>
          <rect x="4" y="31" width="100" height="26" rx="4" strokeWidth="2.5" />
          <text
            x="54"
            y="49.5"
            textAnchor="middle"
            fill="currentColor"
            stroke="none"
            // "RECIBIDA" is the longest word the band holds.
            fontSize={label.length > 7 ? 14.5 : 16}
            fontWeight="800"
            letterSpacing={label.length > 7 ? 0.8 : 1.2}
            style={{ fontFamily: "inherit" }}
          >
            {label.toUpperCase()}
          </text>
        </g>
      </svg>
    </span>
  );
}
