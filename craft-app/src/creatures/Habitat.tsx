import PollyPanel from "../components/PollyPanel";
import PageTitleLogo from "../components/PageTitleLogo";

export default function Habitat() {
  return (
    <div>
      <div className="page-header">
        <div className="title-row">
          <h1><PageTitleLogo name="polly" height={28} /></h1>
        </div>
      </div>

      <PollyPanel />
    </div>
  );
}
