# Nix packaging

The Iris flake exports the macOS Tauri package as `packages.<system>.default`.
It produces `Applications/Iris.app` and the `iris-desktop` executable.
The named package outputs `iris` and `iris-desktop` point to the same package.

## nix-darwin installation

Import `inputs.iris.darwinModules.default` in your nix-darwin configuration
and configure the app.

```nix
programs.iris-desktop = {
  enable = true;
  workspaceUrl = "https://iris.example.com/workspace";
  accessOrigins = [ "https://team.example.com" ];
};
```

Use the actual workspace address and the exact HTTPS origins needed to complete
sign-in. The launcher uses its own WebKit session. Enroll this installation from
the workspace's connection screen and approve it through Soma.

## Build and check

```sh
nix build
nix flake check
```

The package builds the locked Rust dependencies and creates the app bundle.
The checks verify app bundle structure, configuration passed to the launcher,
and rejection of insecure workspace URLs by the activation module. The flake
also exposes a Bun development shell on Apple Silicon macOS and Linux.
