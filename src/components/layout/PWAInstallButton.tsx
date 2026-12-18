import { useState } from 'react';
import { Download } from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="hms-focus flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-[#020B2D] hover:bg-slate-100 cursor-pointer"
      >
        <Download className="h-3.5 w-3.5" />
        <span>Install TAQVION HMS App</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="hms-focus flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-[#020B2D] hover:bg-slate-100 cursor-pointer"
        >
          <Download className="h-3.5 w-3.5" />
          <span>Install on iPhone / iPad</span>
        </button>
        <Modal
          open={showIOSGuide}
          onClose={() => setShowIOSGuide(false)}
          title="Install TAQVION HMS on iOS"
          footer={<Button onClick={() => setShowIOSGuide(false)}>Close</Button>}
        >
          <ol className="list-decimal pl-5 space-y-2 text-sm text-slate-700">
            <li>Tap the <strong>Share</strong> icon in the Safari toolbar.</li>
            <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
            <li>Confirm the name <strong>TAQVION HMS</strong> and tap Add.</li>
          </ol>
        </Modal>
      </>
    );
  }

  return null;
}
