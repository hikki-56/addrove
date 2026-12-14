import ProductDetailWorkspace from "./_components/ProductDetailWorkspace";

export default function ProductDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return <ProductDetailWorkspace params={params} />;
}
