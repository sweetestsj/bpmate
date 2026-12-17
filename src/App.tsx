import { CATEGORIES } from './core/types';

export function App() {
  return (
    <main className="min-h-screen bg-[#121316] text-[#E5E7EB] flex items-center justify-center p-6">
      <section className="w-full max-w-md rounded-xl border border-white/10 bg-[#1A1C20] p-6 space-y-3">
        <p className="text-xs uppercase tracking-widest text-neutral-400">BPMate PWA Shell</p>
        <h1 className="text-xl font-semibold tracking-tight">
          Breast Pathology Sign-Out Trainer
        </h1>
        <p className="text-sm text-neutral-400">
          Domain core initialized across {CATEGORIES.length} fellowship sign-out categories.
        </p>
      </section>
    </main>
  );
}

export default App;
