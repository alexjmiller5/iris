{ lib, stdenvNoCC, fetchurl, unzip
, version ? "1.6.0"
, url ? "https://github.com/alexjmiller5/iris/releases/download/v${version}/Iris-v${version}.zip"
, hash ? "sha256-ZKtzN2+hmbQYH2vmFvvC+1uz0hyKrz6Q8ujlu3rZmIE="
}:
stdenvNoCC.mkDerivation {
  pname = "iris";
  inherit version;
  src = fetchurl { inherit url hash; };
  nativeBuildInputs = [ unzip ];
  phases = [ "unpackPhase" "installPhase" ];
  unpackPhase = ''unzip -q "$src"'';
  # The release is already signed and notarized. Even shebang rewriting or
  # stripping an embedded executable would invalidate its sealed contents.
  dontFixup = true;
  dontStrip = true;
  installPhase = ''
    mkdir -p "$out/Applications"
    cp -R Iris.app "$out/Applications/"
  '';
  meta = {
    description = "Local-first client for catalogued Soma databases";
    homepage = "https://github.com/alexjmiller5/iris";
    platforms = lib.platforms.darwin;
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
  };
}
