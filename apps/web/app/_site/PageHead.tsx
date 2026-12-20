/** The top of every page below the demo: the title and lead on the ink field, continuing the header. */
export function PageHead({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="ink">
      <div className="wrap pb-10 pt-8 lg:pb-12 lg:pt-12">
        <h1 className="display rise max-w-[24ch] text-[2rem] sm:text-[2.5rem] lg:text-[3rem]">{title}</h1>
        {children && <div className="rise rise-2 mt-4 max-w-[68ch] text-muted">{children}</div>}
      </div>
    </div>
  );
}

/** A section heading on paper, with an anchor the home page's proof strip links to. */
export function SectionHead({ id, children }: { id?: string; children: React.ReactNode }) {
  return <h2 id={id} className="display mt-14 scroll-mt-6 text-[1.75rem] first:mt-0">{children}</h2>;
}
