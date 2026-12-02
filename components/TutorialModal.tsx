'use client';

import { useEffect, useRef, useState } from 'react';
import { IconArrowLeft, IconArrowRight, IconCheck, IconClose, IconFile, IconLock, IconQrCode } from './Icons';

const TUTORIAL_KEY = 'peerbridge_tutorial_seen_v1';

interface TutorialModalProps {
  isOpen?: boolean;
  onClose?: () => void;
  autoOpenOnLanding?: boolean;
}

export default function TutorialModal({
  isOpen: externalIsOpen,
  onClose,
  autoOpenOnLanding = false
}: TutorialModalProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [currentStep, setCurrentStep] = useState(0);

  const modalRef = useRef<HTMLDivElement | null>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (externalIsOpen !== undefined) {
      setIsOpen(externalIsOpen);
      if (externalIsOpen) setCurrentStep(0);
    }
  }, [externalIsOpen]);

  useEffect(() => {
    if (autoOpenOnLanding && externalIsOpen === undefined) {
      try {
        if (typeof window !== 'undefined') {
          const seen = localStorage.getItem(TUTORIAL_KEY);
          if (!seen) {
            setIsOpen(true);
          }
        }
      } catch {}
    }
  }, [autoOpenOnLanding, externalIsOpen]);

  useEffect(() => {
    if (isOpen) {
      previouslyFocusedRef.current = document.activeElement as HTMLElement | null;

      const timer = setTimeout(() => {
        const firstFocusable = modalRef.current?.querySelector<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );
        firstFocusable?.focus();
      }, 50);

      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          handleDismiss();
          return;
        }

        if (e.key === 'Tab' && modalRef.current) {
          const focusables = modalRef.current.querySelectorAll<HTMLElement>(
            'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
          );
          if (focusables.length === 0) return;
          const first = focusables[0];
          const last = focusables[focusables.length - 1];

          if (e.shiftKey) {
            if (document.activeElement === first) {
              e.preventDefault();
              last.focus();
            }
          } else {
            if (document.activeElement === last) {
              e.preventDefault();
              first.focus();
            }
          }
        }
      };

      window.addEventListener('keydown', handleKeyDown);
      document.body.style.overflow = 'hidden';

      return () => {
        clearTimeout(timer);
        window.removeEventListener('keydown', handleKeyDown);
        document.body.style.overflow = '';
      };
    }
  }, [isOpen]);

  function handleDismiss() {
    try {
      if (typeof window !== 'undefined') {
        localStorage.setItem(TUTORIAL_KEY, 'true');
      }
    } catch {}
    setIsOpen(false);
    if (previouslyFocusedRef.current) {
      previouslyFocusedRef.current.focus();
    }
    if (onClose) onClose();
  }

  const steps = [
    {
      badge: 'Step 01 / 04',
      Icon: IconFile,
      title: 'Select Files, Folders, or Text',
      description: 'Drop files, select a folder to stream as ZIP, or paste text snippets. Everything is hashed and chunked in a background Web Worker.'
    },
    {
      badge: 'Step 02 / 04',
      Icon: IconQrCode,
      title: 'Share Zero-Knowledge Code or QR',
      description: 'Your browser generates a 32-byte secret and sends only its SHA-256 discovery hash to signaling. Share the 6-digit code, QR code, or deep-link.'
    },
    {
      badge: 'Step 03 / 04',
      Icon: IconLock,
      title: 'ECDH Key Exchange & Approval',
      description: 'Click Approve & Send once. Peers negotiate an ephemeral ECDH P-256 key and encrypt every frame with AES-256-GCM.'
    },
    {
      badge: 'Step 04 / 04',
      Icon: IconCheck,
      title: 'Direct Parallel Streaming & Resume',
      description: 'Large files (>20 MB) stripe across parallel WebRTC channels directly to OPFS disk offsets with automatic interruption recovery.'
    }
  ];

  if (!isOpen) return null;

  const step = steps[currentStep];
  const StepIcon = step.Icon;

  return (
    <div className="modalBackdrop" role="dialog" aria-modal="true" aria-label="How to Use Share Bridge Tutorial">
      <div className="tutorialModalCard" ref={modalRef}>
        <div className="tutorialHeader">
          <span className="tutorialStepBadge mono">{step.badge}</span>
          <button
            type="button"
            className="modalCloseBtn"
            onClick={handleDismiss}
            aria-label="Close tutorial"
          >
            <IconClose />
          </button>
        </div>

        <div className="tutorialBody">
          <div className="tutorialIconBox" aria-hidden="true">
            <StepIcon width={24} height={24} />
          </div>
          <h3 className="tutorialTitle">{step.title}</h3>
          <p className="tutorialDesc">{step.description}</p>

          <div className="tutorialStepDots" role="group" aria-label="Tutorial progress indicators">
            {steps.map((_, idx) => (
              <button
                key={idx}
                type="button"
                className={`stepDot ${idx === currentStep ? 'dotActive' : ''}`}
                onClick={() => setCurrentStep(idx)}
                aria-label={`Go to step ${idx + 1} of 4`}
              />
            ))}
          </div>
        </div>

        <div className="tutorialFooter">
          <div className="footerLeft">
            <button
              type="button"
              className="button buttonGhost buttonSmall skipBtn"
              onClick={handleDismiss}
              title="Skip tutorial and dismiss"
            >
              Skip
            </button>
            {currentStep > 0 && (
              <button
                type="button"
                className="button buttonGhost buttonSmall"
                onClick={() => setCurrentStep((prev) => prev - 1)}
              >
                <IconArrowLeft />
                <span>Back</span>
              </button>
            )}
          </div>

          <div className="footerRight">
            {currentStep < steps.length - 1 ? (
              <button
                type="button"
                className="button buttonPrimary buttonSmall"
                onClick={() => setCurrentStep((prev) => prev + 1)}
              >
                <span>Next Step</span>
                <IconArrowRight />
              </button>
            ) : (
              <button
                type="button"
                className="button buttonPrimary buttonSmall"
                onClick={handleDismiss}
              >
                <span>Start Sharing</span>
                <IconArrowRight />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
