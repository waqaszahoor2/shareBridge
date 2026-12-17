import LandingTransferCard from '@/components/LandingTransferCard';
import HomeHero from '@/components/HomeHero';

export default function HomePage() {
  return (
    <main className="landingRoot">
      <section className="heroSection shell">
        <HomeHero />

        <div className="heroRight">
          <LandingTransferCard />
        </div>
      </section>


    </main>
  );
}
