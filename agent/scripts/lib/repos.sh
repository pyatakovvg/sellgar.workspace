#!/usr/bin/env bash

_REPOS_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_DIR="$(cd "$_REPOS_LIB_DIR/.." && pwd)"
AGENT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
WORKSPACE_DIR="$(cd "$AGENT_DIR/.." && pwd)"

REPOS=(
  "sellgar.workspace"
  "sellgar.infrastructure"
  "sellgar.admin.gateway"
  "sellgar.client.gateway"
  "sellgar.socket.gateway"
  "sellgar.identity.service"
  "sellgar.otp.service"
  "sellgar.product.service"
  "sellgar.outbox.library"
  "sellgar.store.service"
  "sellgar.cart.service"
  "sellgar.order.service"
  "sellgar.fulfillment.service"
  "sellgar.payment.service"
  "sellgar.shop.service"
  "sellgar.file.service"
  "sellgar.media.service"
  "sellgar.ui.admin"
  "sellgar.kit.ui"
  "sellgar.ui.desktop"
  "sellgar.mobile.shop"
  "sellgar.orm.ui"
  "sellgar.app.ui"
  "sellgar.mobile"
)

CLONE_REPOS=(
  "sellgar.infrastructure"
  "sellgar.admin.gateway"
  "sellgar.client.gateway"
  "sellgar.socket.gateway"
  "sellgar.identity.service"
  "sellgar.otp.service"
  "sellgar.product.service"
  "sellgar.outbox.library"
  "sellgar.store.service"
  "sellgar.cart.service"
  "sellgar.order.service"
  "sellgar.fulfillment.service"
  "sellgar.payment.service"
  "sellgar.shop.service"
  "sellgar.file.service"
  "sellgar.media.service"
  "sellgar.ui.admin"
  "sellgar.kit.ui"
  "sellgar.ui.desktop"
  "sellgar.mobile.shop"
  "sellgar.orm.ui"
  "sellgar.app.ui"
  "sellgar.mobile"
)

repo_dir() {
  local repo="$1"

  case "$repo" in
    sellgar.workspace)
      printf '%s\n' "$WORKSPACE_DIR"
      ;;
    sellgar.infrastructure)
      printf '%s\n' "$WORKSPACE_DIR/infrastructure/sellgar.infrastructure"
      ;;
    sellgar.admin.gateway)
      printf '%s\n' "$WORKSPACE_DIR/backend/gateway/sellgar.admin.gateway"
      ;;
    sellgar.client.gateway)
      printf '%s\n' "$WORKSPACE_DIR/backend/gateway/sellgar.client.gateway"
      ;;
    sellgar.socket.gateway)
      printf '%s\n' "$WORKSPACE_DIR/backend/gateway/sellgar.socket.gateway"
      ;;
    sellgar.identity.service)
      printf '%s\n' "$WORKSPACE_DIR/backend/service/sellgar.identity.service"
      ;;
    sellgar.otp.service)
      printf '%s\n' "$WORKSPACE_DIR/backend/service/sellgar.otp.service"
      ;;
    sellgar.product.service)
      printf '%s\n' "$WORKSPACE_DIR/backend/service/sellgar.product.service"
      ;;
    sellgar.outbox.library)
      printf '%s\n' "$WORKSPACE_DIR/backend/service/sellgar.product.service/code/library/sellgar.outbox.library"
      ;;
    sellgar.store.service)
      printf '%s\n' "$WORKSPACE_DIR/backend/service/sellgar.store.service"
      ;;
    sellgar.cart.service)
      printf '%s\n' "$WORKSPACE_DIR/backend/service/sellgar.cart.service"
      ;;
    sellgar.order.service)
      printf '%s\n' "$WORKSPACE_DIR/backend/service/sellgar.order.service"
      ;;
    sellgar.fulfillment.service)
      printf '%s\n' "$WORKSPACE_DIR/backend/service/sellgar.fulfillment.service"
      ;;
    sellgar.payment.service)
      printf '%s\n' "$WORKSPACE_DIR/backend/service/sellgar.payment.service"
      ;;
    sellgar.shop.service)
      printf '%s\n' "$WORKSPACE_DIR/backend/service/sellgar.shop.service"
      ;;
    sellgar.file.service)
      printf '%s\n' "$WORKSPACE_DIR/backend/service/sellgar.file.service"
      ;;
    sellgar.media.service)
      printf '%s\n' "$WORKSPACE_DIR/backend/service/sellgar.media.service"
      ;;
    sellgar.ui.admin)
      printf '%s\n' "$WORKSPACE_DIR/frontend/sellgar.ui.admin"
      ;;
    sellgar.kit.ui)
      printf '%s\n' "$WORKSPACE_DIR/frontend/sellgar.ui.admin/code/library/sellgar.kit.ui"
      ;;
    sellgar.ui.desktop)
      printf '%s\n' "$WORKSPACE_DIR/frontend/sellgar.ui.desktop"
      ;;
    sellgar.mobile.shop)
      printf '%s\n' "$WORKSPACE_DIR/frontend/sellgar.mobile.shop"
      ;;
    sellgar.orm.ui)
      printf '%s\n' "$WORKSPACE_DIR/frontend/sellgar.ui.admin/code/library/sellgar.orm.ui"
      ;;
    sellgar.app.ui)
      printf '%s\n' "$WORKSPACE_DIR/frontend/sellgar.ui.admin/code/library/sellgar.app.ui"
      ;;
    sellgar.mobile)
      printf '%s\n' "$WORKSPACE_DIR/mobile/sellgar.mobile"
      ;;
    *)
      return 1
      ;;
  esac
}

repo_path() {
  local repo="$1"
  local dir
  dir="$(repo_dir "$repo")" || return 1
  realpath --relative-to="$WORKSPACE_DIR" "$dir"
}

repo_superproject_dir() {
  local repo="$1"

  case "$repo" in
    sellgar.outbox.library)
      repo_dir "sellgar.product.service"
      ;;
    sellgar.kit.ui|sellgar.orm.ui|sellgar.app.ui)
      repo_dir "sellgar.ui.admin"
      ;;
    *)
      printf '%s\n' "$WORKSPACE_DIR"
      ;;
  esac
}

repo_superproject_path() {
  local repo="$1"
  local dir superproject_dir

  dir="$(repo_dir "$repo")" || return 1
  superproject_dir="$(repo_superproject_dir "$repo")" || return 1
  realpath --relative-to="$superproject_dir" "$dir"
}
