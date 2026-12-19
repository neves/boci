{
  description = "Fast Bun drop-in replacement for the OCI CLI";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs = { self, nixpkgs }:
    let
      version = "0.0.3";
      sources = {
        x86_64-linux = {
          asset = "boci-linux-x64";
          sha256 = "e5bd3349eadd32fc86602033afcc56b907e1d3b140ed2c879904663c93714696";
        };
        aarch64-linux = {
          asset = "boci-linux-arm64";
          sha256 = "635c8228183d3371d886ee11d8e4026c33b832d64cb59b5458abfee0357689fe";
        };
        x86_64-darwin = {
          asset = "boci-darwin-x64";
          sha256 = "adac367acbaaf26a9fb0f62be03950a87f8b13a89e5f634eb8ce4813e55da058";
        };
        aarch64-darwin = {
          asset = "boci-darwin-arm64";
          sha256 = "89e4ff47be7998d3a43b78898cc33ca3765f0baeb4c0c123183e14ad63a0e235";
        };
      };
      forAllSystems = f:
        nixpkgs.lib.genAttrs (builtins.attrNames sources) (system:
          f system (import nixpkgs { inherit system; }) sources.${system});
    in
    {
      packages = forAllSystems (system: pkgs: src: {
        default = pkgs.stdenv.mkDerivation {
          pname = "boci";
          inherit version;
          src = pkgs.fetchurl {
            url = "https://github.com/neves/boci/releases/download/v${version}/${src.asset}";
            inherit (src) sha256;
          };
          dontUnpack = true;
          dontStrip = true;
          installPhase = ''
            install -Dm755 $src $out/bin/boci
          '';
        };
      });
    };
}
