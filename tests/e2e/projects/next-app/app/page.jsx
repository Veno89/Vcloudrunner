export const dynamic = 'force-dynamic';

export default function Page() {
  return <h1>next runtime {process.env.RUNTIME_NOTE}, public {process.env.NEXT_PUBLIC_NOTE}</h1>;
}
