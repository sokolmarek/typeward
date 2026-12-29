/// Android's own allocator has a fixed amount of room for every size of block. A
/// document of 850 pages fills it, and the next allocation ends the program while
/// gigabytes are free.
#[cfg(target_os = "android")]
#[global_allocator]
static ALLOCATOR: mimalloc::MiMalloc = mimalloc::MiMalloc;

fn main() {
    #[cfg(not(target_os = "ios"))]
    typeward_lib::run_typst_worker();
}
