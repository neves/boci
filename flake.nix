{
  description = "Fast Bun drop-in replacement for the OCI CLI";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs = { self, nixpkgs }:
    let
      version = "0.0.4";
      sources = {
        x86_64-linux = {
          asset = "boci-linux-x64";
          sha256 = "96e1553e40a802b38fdaeba6a0e100a117f7e43b84e2073014f1e90a302b60ac";
        };
        aarch64-linux = {
          asset = "boci-linux-arm64";
          sha256 = "39abf2c44320002c8ca32e3a7a7dd38539d3cae39dced691001291411df19706";
        };
        x86_64-darwin = {
          asset = "boci-darwin-x64";
          sha256 = "1f35404ed1b9a91a6b25dd33a121465d352ec11c625116895bccd58a52a72acd";
        };
        aarch64-darwin = {
          asset = "boci-darwin-arm64";
          sha256 = "b6fc499a5e8f50d487bdd0234659c03568bd43c664182bb875dae13e7e39f3df";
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
