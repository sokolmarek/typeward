fn main() {
    #[cfg(not(target_os = "ios"))]
    typeward_lib::run_typst_worker();
}
